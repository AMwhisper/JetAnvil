import { spawn } from "node:child_process";
import type { DiscoveryReport } from "./index.ts";

// Keep this trusted helper in the extension bundle. The isolated interpreter
// receives bounded text via stdin. No project paths, imports or setup calls run.
const parser = String.raw`
import ast, configparser, json, re, resource, sys, xml.etree.ElementTree as ET, zipfile
resource.setrlimit(resource.RLIMIT_CPU, (6,6))
resource.setrlimit(resource.RLIMIT_AS, (256*1024**2,256*1024**2))
try:
    import tomllib
except ImportError:
    tomllib = None

data = json.load(sys.stdin)
out = dict(dependencies=[], packages=[], interfaces=[], issues=[], rosIssues=[], webApps=[], visualization=[], imports=[], listed=[], entries=[])
def issue(message):
    out["issues"].append(dict(path=path, message=message))

def dependency(kind, name, phase, line, confidence="declared", version=None):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._+-]*", name):
        issue("Unrecognized package name. Review the manifest.")
        return
    item = dict(kind=kind, name=name, phase=phase, source=path, line=line, confidence=confidence)
    if version:
        item["version"] = version
    out["dependencies"].append(item)

def requirement(raw, line, phase="run"):
    # The adaptation check reads the full text, including extras, markers and options such as -r.
    if len(out["listed"]) < 2000:
        out["listed"].append(dict(path=path, line=line, text=raw.strip(), phase=phase))
    # Complex requirements, markers and URLs must not be silently flattened.
    value = re.fullmatch(r"([\w.-]+)(.*)", raw.strip(), re.ASCII)
    spec = value[2].strip() if value else ""
    if value and (not spec or all(re.fullmatch(r"(?:===|==|!=|~=|>=|<=|>|<)\s*[\w.*+!-]+",part.strip(),re.ASCII) for part in spec.split(","))):
        dependency("python", value[1], phase, line, version=spec)
    else:
        issue("Review unsupported Python requirement at line " + str(line))

def visualization_hints(tree, suggest):
    # Accept top-level bindings only. Refuse ambiguous names anywhere in the
    # file instead of guessing which function scope owns a shadowed import.
    bindings = {}
    excluded = set()
    for stmt in tree.body:
        if not isinstance(stmt, (ast.Import, ast.ImportFrom)):
            continue
        for item in stmt.names:
            if isinstance(stmt, ast.Import) and item.name == "jetanvil_viz":
                kind = "module"
            elif (isinstance(stmt, ast.ImportFrom) and not stmt.level and
                  stmt.module == "jetanvil_viz" and item.name == "start"):
                kind = "function"
            else:
                continue
            name = item.asname or item.name
            if name in bindings:
                excluded.add(name)
            bindings[name] = (kind, item)
    if not bindings:
        return
    for n in ast.walk(tree):
        if isinstance(n, ast.alias):
            if n.name == "*":
                return
            name = n.asname or n.name.split(".")[0]
            if name in bindings and bindings[name][1] is not n:
                excluded.add(name)
        elif isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
            excluded.add(n.id)
        elif isinstance(n, ast.Attribute) and isinstance(n.ctx, (ast.Store, ast.Del)):
            if n.attr == "start" and isinstance(n.value, ast.Name):
                excluded.add(n.value.id)
        elif isinstance(n, ast.arg):
            excluded.add(n.arg)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.ExceptHandler,
                            ast.MatchAs, ast.MatchStar)):
            excluded.add(n.name)
        elif isinstance(n, ast.MatchMapping):
            excluded.add(n.rest)
    if not (bindings.keys() - excluded):
        return
    for n in ast.walk(tree):
        if not isinstance(n, ast.Call) or n.args or any(arg.arg is None for arg in n.keywords):
            continue
        if isinstance(n.func, ast.Name):
            key, kind = n.func.id, "function"
        elif (isinstance(n.func, ast.Attribute) and n.func.attr == "start"
              and isinstance(n.func.value, ast.Name)):
            key, kind = n.func.value.id, "module"
        else:
            continue
        if key not in bindings or key in excluded:
            continue
        actual, binding = bindings[key]
        if actual != kind or binding.lineno > n.lineno:
            continue
        ports = [arg.value for arg in n.keywords if arg.arg == "port"]
        if len(ports) == 1 and isinstance(ports[0], ast.Constant):
            number = ports[0].value
            if type(number) is int and 1024 <= number <= 65535:
                suggest("JetAnvil Visualization", number, n)

# These hints are never executable defaults. Only read literal call arguments
# and simple self.port assignments in the class that owns the web server.
def web_hints(tree, modules):
    def label(expr):
        return getattr(expr, "id", getattr(expr, "attr", None))
    def suggest(name, number, node):
        if type(number) is int and 1 <= number <= 65535 and len(out["webApps"]) < 128:
            out["webApps"].append(dict(name=name, port=number, path="/", source=path, line=node.lineno))
    if any(name.split(".")[0] == "jetanvil_viz" for name in modules):
        # Deployment checks do not need to infer a callable or its port.
        out["visualization"].append(path)
        visualization_hints(tree, suggest)
    if "streamlit" in modules:
        suggest("Streamlit (default)", 8501, tree.body[0])
    if "django.core.management" in modules and path.rsplit("/", 1)[-1] == "manage.py":
        suggest("Django (default)", 8000, tree.body[0])
    if not modules.intersection(("flask", "uvicorn", "gradio", "http.server")):
        return
    flask = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and label(node.value.func) == "Flask":
            flask.update(label(target) for target in node.targets)
    def self_port(node):
        return isinstance(node, ast.Attribute) and node.attr == "port" and label(node.value) == "self"
    def constructor_port(cls):
        for init in cls.body:
            if not isinstance(init, ast.FunctionDef) or init.name != "__init__":
                continue
            defaults = dict(zip((arg.arg for arg in reversed(init.args.args)), reversed(init.args.defaults)))
            for stmt in init.body:
                if isinstance(stmt, ast.Assign) and any(map(self_port, stmt.targets)):
                    value = defaults.get(stmt.value.id) if isinstance(stmt.value, ast.Name) else stmt.value
                    return value.value if isinstance(value, ast.Constant) else None
    class Calls(ast.NodeVisitor):
        port = None
        def visit_ClassDef(self, node):
            previous, self.port = self.port, constructor_port(node)
            self.generic_visit(node)
            self.port = previous
        def visit_Call(self, node):
            self.generic_visit(node)
            if any(kw.arg is None for kw in node.keywords):
                return
            fields = {kw.arg:kw.value for kw in node.keywords}
            method = label(node.func)
            receiver = label(getattr(node.func, "value", None))
            if method == "run" and receiver in flask and "flask" in modules:
                port = fields.get("port", node.args[1] if len(node.args)>1 else None)
                number = self.port if self_port(port) else getattr(port,"value",None)
                suggest("Flask", 5000 if port is None else number, node)
            elif method == "run" and receiver == "uvicorn" and "uvicorn" in modules:
                suggest("Uvicorn", getattr(fields["port"],"value",None) if "port" in fields else 8000, node)
            elif method == "launch" and "gradio" in modules:
                suggest("Gradio", getattr(fields["server_port"],"value",None) if "server_port" in fields else 7860, node)
            elif method in ("HTTPServer", "ThreadingHTTPServer") and "http.server" in modules and node.args:
                host = node.args[0]
                if isinstance(host, ast.Tuple) and len(host.elts) == 2:
                    suggest("Python HTTP", getattr(host.elts[1],"value",None), node)
    Calls().visit(tree)

# An import inside try/except ImportError or "if TYPE_CHECKING" may be missing on purpose.
class Imports(ast.NodeVisitor):
    optional = 0
    def visit_Try(self, node):
        caught = {getattr(n, "id", "") for h in node.handlers for n in ast.walk(h.type or ast.Name("Exception"))}
        guarded = bool(caught & {"ImportError", "ModuleNotFoundError", "Exception", "BaseException"})
        self.optional += guarded
        for child in node.body:
            self.visit(child)
        self.optional -= guarded
        for child in [*node.handlers, *node.orelse, *node.finalbody]:
            self.visit(child)
    def visit_If(self, node):
        typing = "TYPE_CHECKING" in {getattr(n, "id", getattr(n, "attr", "")) for n in ast.walk(node.test)}
        self.optional += typing
        for child in node.body:
            self.visit(child)
        self.optional -= typing
        for child in node.orelse:
            self.visit(child)
    def add(self, module, names, node):
        first = module.split(".")[0]
        if first not in sys.stdlib_module_names and first not in local and len(out["imports"]) < 5000:
            out["imports"].append(dict(module=module, names=names, path=path, line=node.lineno, optional=self.optional > 0))
    def visit_Import(self, node):
        for item in node.names:
            self.add(item.name, [], node)
    def visit_ImportFrom(self, node):
        if not node.level and node.module:
            self.add(node.module, [item.name for item in node.names[:16]], node)

# A file that starts something when Python runs it, and only then.
def starts(tree):
    for node in tree.body:
        if isinstance(node, ast.If) and isinstance(node.test, ast.Compare) and len(node.test.comparators) == 1:
            sides = [node.test.left, node.test.comparators[0]]
            if (any(getattr(side, "id", "") == "__name__" for side in sides)
                    and any(getattr(side, "value", "") == "__main__" for side in sides)):
                return True
    return False

def python_file(text):
    tree = ast.parse(text)
    Imports().visit(tree)
    if starts(tree):
        out["entries"].append(path)
    modules = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and path.endswith("setup.py") and getattr(node.func,"id",getattr(node.func,"attr","")) == "setup":
            for kw in node.keywords:
                if kw.arg == "install_requires":
                    if not isinstance(kw.value, (ast.List, ast.Tuple)):
                        issue("Dynamic install_requires needs review.")
                        continue
                    for part in kw.value.elts:
                        if isinstance(part, ast.Constant) and isinstance(part.value, str):
                            requirement(part.value, part.lineno)
                        else:
                            issue("Dynamic install_requires item needs review.")
                elif kw.arg is None:
                    issue("Dynamic setup arguments need review.")
        if isinstance(node, ast.Import):
            imports = [mod.name for mod in node.names]
        elif isinstance(node, ast.ImportFrom) and not node.level and node.module:
            imports = [node.module]
            if node.module.endswith((".msg",".srv",".action")):
                for symbol in node.names:
                    if symbol.name != "*":
                        out["interfaces"].append(dict(role="requires",kind="ros2",name=node.module+"."+symbol.name,source=path))
        else:
            continue
        modules.update(imports)
        for mod in imports:
            name = mod.split(".")[0]
            if name in sys.stdlib_module_names or name in local:
                continue
            kind = "ros2" if name=="rclpy" or mod.endswith((".msg",".srv",".action")) else "python"
            dependency(kind, name, "run", node.lineno, "detected")
    web_hints(tree, modules)

def manifest(text):
    # Only UTF-8 text reaches this helper. Never expand DTDs, include files or load remote schemas.
    if "\x00" in text or re.search(r"<!DOCTYPE|<!ENTITY",text,re.I):
        raise ValueError()
    root = ET.fromstring(text)
    name = root.findtext("name","").strip()
    if (root.tag != "package" or len(root.findall("name")) != 1 or len(root.find("name"))
            or not re.fullmatch("[a-zA-Z][a-zA-Z0-9_-]{0,127}",name)):
        raise ValueError()
    def unsupported(message):
        out["rosIssues"].append(dict(path=path,message=message))
    if any("condition" in node.attrib for node in root.iter()):
        unsupported("Conditional ROS dependencies or exports cannot be resolved statically.")
    if root.get("format") not in (None,"2","3"):
        unsupported("Unsupported ROS package format. Use package format 2 or 3.")
    types = root.findall("export/build_type")
    build = root.findtext("export/build_type","unknown").strip()
    if len(types)!=1 or len(types[0]) or build not in ("ament_cmake","ament_python"):
        unsupported("Declare exactly one supported ROS 2 build type (ament_cmake or ament_python).")
    out["packages"].append(dict(name=name,path=path,buildType=build))
    phases = {"exec_depend":["run"], "run_depend":["run"], "depend":["build","run"],
              "build_depend":["build"], "build_export_depend":["build"], "buildtool_depend":["build"],
              "buildtool_export_depend":["build"], "test_depend":["verify"], "doc_depend":["verify"]}
    for child in root:
        if child.tag not in phases:
            if child.tag.endswith("_depend") or "}" in child.tag:
                unsupported("Unsupported group or namespaced ROS dependency. Declare direct dependencies.")
            continue
        dep = (child.text or "").strip()
        if len(child) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._+-]{0,255}",dep):
            unsupported("Invalid ROS package dependency.")
            continue
        conditional = bool(child.attrib)
        if conditional:
            issue("Review versioned or conditional ROS dependency.")
            unsupported("Versioned or conditional ROS dependencies require manual review.")
        for phase in phases[child.tag]:
            dependency("ros2",dep,phase,line_of("<"+child.tag), "detected" if conditional else "declared")

def line_of(value):
    return text.count("\n",0,max(0,text.find(value))) + 1

def pyproject(text):
    if tomllib:
        config = tomllib.loads(text)
        if "dependencies" in config.get("project",{}).get("dynamic",[]):
            issue("Dynamic dependencies need review.")
        for table, field, phase in [("project","dependencies","run"),("build-system","requires","build")]:
            values = config.get(table,{}).get(field,[])
            if not isinstance(values,list):
                raise ValueError()
            for raw in values:
                requirement(raw,line_of(raw),phase)
        return
    # Python 3.10 has no stdlib TOML reader. Accept only simple literal arrays
    # as suggestions and surface the limitation in the preview.
    issue("Python 3.10 detected. Review TOML dependencies or use Python 3.11+ for full TOML parsing.")
    for section in re.finditer(r"^\s*\[(project|build-system)\][ \t]*$(.*?)(?=^\[|\Z)",text,re.M|re.S):
        key,phase=("dependencies","run") if section[1]=="project" else ("requires","build")
        match=re.search(r"^\s*"+key+r"\s*=\s*(\[[^\]]*\])",section[2],re.M)
        if match:
            for raw in ast.literal_eval(match[1]):
                requirement(raw,line_of(raw),phase)

def setup_config(text):
    config = configparser.RawConfigParser(strict=False)
    config.read_string(text)
    for raw in config.get("options", "install_requires", fallback="").splitlines():
        if raw.split("#",1)[0].strip():
            requirement(raw.split("#",1)[0], line_of(raw.strip()))

local = set(data["local"])
# A project can bring packages in an archive and add it to sys.path. Only the names inside are read.
for archive in data["archives"]:
    try:
        with zipfile.ZipFile(archive) as inside:
            for name in inside.namelist()[:20000]:
                top, _, rest = name.partition("/")
                if rest == "__init__.py" or not rest and top.endswith(".py"):
                    local.add(top.removesuffix(".py"))
    except (OSError, ValueError, zipfile.BadZipFile, NotImplementedError):
        pass
for path,text in data["files"].items():
    try:
        if path.endswith(".py"):
            python_file(text)
        elif path.rsplit("/",1)[-1]=="package.xml":
            manifest(text)
        elif path.endswith("pyproject.toml"):
            pyproject(text)
        elif path.rsplit("/",1)[-1]=="setup.cfg":
            setup_config(text)
        else:
            for line,raw in enumerate(text.splitlines(),1):
                raw = raw.split("#",1)[0].strip()
                if raw:
                    requirement(raw,line)
    except (ValueError, SyntaxError, ET.ParseError, TypeError, AttributeError, RecursionError, configparser.Error):
        issue("Cannot statically parse this source. Review manually.")
print(json.dumps(out))
`;

export type ImportedModule = {
  module: string;
  names: string[];
  path: string;
  line: number;
  optional: boolean;
};
export type ListedLine = { path: string; line: number; text: string; phase: "run" | "build" };

export function inspectMetadata(
  files: Record<string, string>,
  local: string[],
  /** Absolute paths of ZIP archives in the project. */
  archives: string[] = [],
) {
  type Evidence = Pick<DiscoveryReport, "dependencies" | "packages" | "interfaces" | "issues" | "webApps"> & {
    rosIssues: DiscoveryReport["issues"];
    visualization: string[];
    imports: ImportedModule[];
    listed: ListedLine[];
    /** Files that start a program, in the order of the request. */
    entries: string[];
  };
  return new Promise<Evidence>((resolve, reject) => {
    const child = spawn("/usr/bin/python3", ["-I", "-B", "-S", "-c", parser], {
      cwd: "/",
      env: { LANG: "C.UTF-8" },
      stdio: ["pipe", "pipe", "ignore"],
      timeout: 10000,
    });
    let output = "";
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (output.length > 4 * 1024 * 1024) child.kill();
    });
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("Static inspection failed"));
      try {
        resolve(JSON.parse(output));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({ files, local, archives }));
  });
}
