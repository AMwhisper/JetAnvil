import { expect, it } from "vitest";
import { lastLine, tracebackFrames } from "../src/failure.ts";

const release = "a".repeat(64);
const files = "/home/dev/.jetanvil/projects/1/dev/releases/" + release + "/files/";
const traceback = [
  "Traceback (most recent call last):",
  '  File "' + files + 'src/detect.py", line 14, in <module>',
  "    for frame in frames(options.sorce):",
  '  File "' + files + 'src/camera.py", line 9, in frames',
  "    return cv2.VideoCapture(path)",
  '  File "/usr/lib/python3/dist-packages/cv2/__init__.py", line 88, in wrapper',
  "AttributeError: 'Namespace' object has no attribute 'sorce'",
  "",
].join("\r\n");

it("reads the reason from the end of the output", () => {
  expect(lastLine(traceback)).toBe("AttributeError: 'Namespace' object has no attribute 'sorce'");
  expect(lastLine("  \r\n\n")).toBeUndefined();
  expect(lastLine("x".repeat(500))).toHaveLength(200);
});

it("lists the frames of the project from the deepest one, never those of a library", () => {
  expect(tracebackFrames(traceback, release)).toEqual([
    { path: "src/camera.py", line: 9 },
    { path: "src/detect.py", line: 14 },
  ]);
  expect(tracebackFrames('File "detect.py", line 3', release)).toEqual([{ path: "detect.py", line: 3 }]);
  // The Runner opens the release and the packages as folders. Only the sources tell them apart.
  const opened = [
    'File "/proc/self/fd/13/detect.py", line 34, in <module>',
    'File "/proc/self/fd/9/lib/python3.12/site-packages/flask/app.py", line 20, in run',
  ].join("\n");
  expect(tracebackFrames(opened, release)).toEqual([
    { path: "lib/python3.12/site-packages/flask/app.py", line: 20 },
    { path: "detect.py", line: 34 },
  ]);
  // Another release, generated code and a program without a traceback have no local line.
  expect(tracebackFrames(traceback, "b".repeat(64))).toEqual([]);
  expect(tracebackFrames('File "<string>", line 1', release)).toEqual([]);
  expect(tracebackFrames("Segmentation fault", release)).toEqual([]);
});
