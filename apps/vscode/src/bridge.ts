import { validateRemotePath } from "@jetanvil/controller";
import { taskNames, type TaskName } from "@jetanvil/core";
import {
  checkActions,
  processActions,
  webActions,
  orchestrationActions,
  explorerActions,
  projectSections,
  deviceSections,
  scenarioLabels,
  type Scenario,
  type ViewMessage,
  type DeviceId,
} from "./protocol.ts";

export function isDeviceId(id: unknown): id is DeviceId {
  return id === "local" || id === "orin-sample";
}

export function isScenario(value: unknown): value is Scenario {
  return typeof value === "string" && Object.hasOwn(scenarioLabels, value);
}

export function isTask(value: unknown): value is TaskName {
  return typeof value === "string" && taskNames.some((task) => value === task);
}

export function isSelection(value: unknown): value is TaskName[] {
  return (
    Array.isArray(value) &&
    ((value.length === 1 && isTask(value[0])) ||
      (value.length === 2 && value[0] === "run" && value[1] === "verify"))
  );
}

function isProjectKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    !/\/(constructor|prototype)$/.test(key) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[a-z][a-z0-9_-]{0,63}$/.test(
      key,
    )
  );
}

/** Only accept known intents. File paths and command IDs never come from the page. */
export function parseMessage(raw: unknown, expectedRevision: number | undefined): ViewMessage | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const { type, tasks, tab, scenario, revision, path, id, deviceId, name } = raw as Record<string, unknown>;
  if (type !== "ready" && (expectedRevision === undefined || revision !== expectedRevision)) return;
  switch (type) {
    case "ready":
    case "discover":
    case "cancelProbe":
    case "sshConnect":
    case "sshReconnect":
    case "sshDisconnect":
    case "projectBuild":
    case "projectPreview":
    case "projectDeploy":
    case "releaseDetails":
    case "selectTarget":
    case "projectDirectory":
    case "projectLinkName":
    case "workspaceStatus":
    case "workspacePrepare":
    case "artifactPreview":
    case "artifactSync":
    case "source":
    case "refresh":
    case "execute":
    case "showLogs":
      return { type };
    case "check": {
      const { item, index } = raw as Record<string, unknown>;
      const action = checkActions.find((key) => key === (raw as Record<string, unknown>).action);
      if (!action) return;
      if (action === "addVisualizationSdk" || action === "fileSelection" || action === "openSetup") {
        if (
          Object.keys(raw).some((key) => !["type", "action", "revision", "item"].includes(key)) ||
          typeof item !== "string" ||
          !/^visualization:[0-9a-f]{24}$/.test(item)
        )
          return;
        return { type, action, item };
      }
      if (action === "setup" || action === "recoverSetup") {
        // The host supplies the target, plan and approval. Neither action accepts arguments.
        if (Object.keys(raw).some((key) => !["type", "action", "revision"].includes(key))) return;
        return { type, action };
      }
      // The host looks both up in the result it keeps. They never carry a path or a command.
      if (item !== undefined && (typeof item !== "string" || !item || item.length > 1200)) return;
      if (
        index !== undefined &&
        (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 200)
      )
        return;
      return { type, action, ...(item !== undefined && { item }), ...(index !== undefined && { index }) };
    }
    case "monitor": {
      const { action, interval } = raw as Record<string, unknown>;
      if (action === "pause" || action === "resume") return { type, action };
      if (action === "interval" && (interval === 1 || interval === 2 || interval === 5))
        return { type, action, interval };
      break;
    }
    case "acknowledgeAlert": {
      const { key, id } = raw as Record<string, unknown>;
      if (isProjectKey(key) && typeof id === "string" && /^[a-f0-9]{16}$/.test(id)) return { type, key, id };
      break;
    }
    case "userManager": {
      const { action } = raw as Record<string, unknown>;
      if (action === "start" || action === "stop" || action === "refresh") return { type, action };
      break;
    }
    case "orchestrationAction": {
      const action = orchestrationActions.find((key) => key === (raw as Record<string, unknown>).action);
      if (action) return { type, action };
      break;
    }
    case "serviceAction": {
      const { key, action, restart, releaseId } = raw as Record<string, unknown>;
      if (!isProjectKey(key)) return;
      if (
        action === "install" &&
        (restart === "no" || restart === "on-failure") &&
        typeof releaseId === "string" &&
        /^[a-f0-9]{64}$/.test(releaseId)
      )
        return { type, key, action, restart, releaseId };
      if (
        action === "start" ||
        action === "restart" ||
        action === "stop" ||
        action === "enable" ||
        action === "disable" ||
        action === "remove" ||
        action === "linger" ||
        action === "refresh" ||
        action === "logs" ||
        action === "clearLogs"
      )
        return { type, key, action };
      break;
    }
    case "projectDiff": {
      const { index } = raw as Record<string, unknown>;
      if (typeof index === "number" && Number.isInteger(index) && index >= 0 && index < 2000)
        return { type, index };
      break;
    }
    case "projectUninstall": {
      const { key } = raw as Record<string, unknown>;
      if (isProjectKey(key)) return { type, key };
      break;
    }
    case "releaseAction": {
      const { action, key, releaseId, index } = raw as Record<string, unknown>;
      if (!isProjectKey(key)) return;
      if (action === "history" || action === "details") return { type, action, key };
      if (typeof releaseId !== "string" || !/^[a-f0-9]{64}$/.test(releaseId)) return;
      if (
        action === "compare" &&
        typeof index === "number" &&
        Number.isInteger(index) &&
        index >= 0 &&
        index < 4000
      )
        return { type, action, key, releaseId, index };
      if (
        action === "verify" ||
        action === "rollback" ||
        action === "discard" ||
        action === "launch" ||
        action === "markStable" ||
        action === "unmarkStable" ||
        action === "delete"
      )
        return { type, action, key, releaseId };
      break;
    }
    case "registryAction": {
      const { action } = raw as Record<string, unknown>;
      if (action === "local" || action === "ssh" || action === "sample") return { type, action };
      break;
    }
    case "rosInstall": {
      const { action, digest } = raw as Record<string, unknown>;
      if (action === "check" || action === "plan") return { type, action };
      if (action === "install" && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest))
        return { type, action, digest };
      break;
    }
    case "aptAction": {
      const { action, digest } = raw as Record<string, unknown>;
      if (action === "check") return { type, action };
      if (action === "install" && typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest))
        return { type, action, digest };
      break;
    }
    case "environmentAction": {
      const { action, key, source, digest } = raw as Record<string, unknown>;
      if (!isProjectKey(key)) return;
      if (action === "check" || action === "install" || action === "resolve" || action === "discard")
        return { type, action, key };
      if (
        (action === "apply" || action === "rollback") &&
        typeof digest === "string" &&
        /^[a-f0-9]{64}$/.test(digest)
      )
        return { type, action, key, digest };
      if (action === "source" && (source === "wheelhouse" || source === "pypi"))
        return { type, action, key, source };
      break;
    }
    case "remoteFiles": {
      const { action, key, root, path, name } = raw as Record<string, unknown>;
      if (!isProjectKey(key)) return;
      if (action === "upload") return { type, action, key };
      try {
        if (action === "list" && (root === "current" || root === "shared") && typeof path === "string")
          return { type, action, key, root, path: validateRemotePath(path, true) };
        if (action === "download" && typeof name === "string" && !name.includes("/"))
          return { type, action, key, name: validateRemotePath(name) };
      } catch {
        return;
      }
      break;
    }
    case "webApp": {
      const { action, key } = raw as Record<string, unknown>;
      if (action === "headless") return { type, action };
      if (!isProjectKey(key)) return;
      if (action === "add") return { type, action, key };
      const known = webActions.find((a) => a === action);
      if (
        known &&
        typeof id === "string" &&
        /^[a-z][a-z0-9_-]{0,63}$/.test(id) &&
        !["constructor", "prototype"].includes(id)
      )
        return { type, action: known, key, id };
      return;
    }
    case "forwardPort": {
      const { action, localPort, remotePort } = raw as Record<string, unknown>;
      if (
        typeof localPort !== "number" ||
        !Number.isInteger(localPort) ||
        localPort < 1024 ||
        localPort > 65535
      )
        return;
      if (action === "stop") return { type, action, localPort };
      if (
        action === "start" &&
        typeof remotePort === "number" &&
        Number.isInteger(remotePort) &&
        remotePort >= 1 &&
        remotePort <= 65535
      )
        return { type, action, localPort, remotePort };
      break;
    }
    case "rowSession": {
      const { action, key, lane } = raw as Record<string, unknown>;
      if (
        isProjectKey(key) &&
        (lane === "app" || lane === "shell") &&
        (action === "show" || action === "stop")
      )
        return { type, action, key, lane };
      break;
    }
    case "explorer": {
      const { action, key, section } = raw as Record<string, unknown>;
      if (section !== undefined) {
        if (action === "open") {
          const resource = deviceSections.find((item) => item === section);
          if (resource) return { type, action, section: resource };
        }
        if (action === "select" && isProjectKey(key)) {
          const detail = projectSections.find((item) => item === section);
          if (detail) return { type, action, key, section: detail };
        }
        return;
      }
      if (action === "open" || action === "back" || action === "refresh") return { type, action };
      const known = explorerActions.find((item) => item === action);
      if (known && isProjectKey(key)) return { type, action: known, key };
      break;
    }
    case "process": {
      const action = processActions.find((key) => key === (raw as Record<string, unknown>).action);
      if (action) return { type, action };
      break;
    }
    case "artifactSelect": {
      const { role } = raw as Record<string, unknown>;
      if (role === "model" || role === "application" || role === "engine") return { type, role };
      break;
    }
    case "engineTask": {
      const { operation } = raw as Record<string, unknown>;
      if (operation === "build" || operation === "reuse" || operation === "verify")
        return { type, operation };
      break;
    }
    case "liveInput": {
      const { action } = raw as Record<string, unknown>;
      if (
        action === "choose" ||
        action === "sample" ||
        action === "clear" ||
        action === "fps" ||
        action === "stop"
      )
        return { type, action };
      break;
    }
    case "videoInput":
    case "imageInput": {
      const { action } = raw as Record<string, unknown>;
      if (action === "choose" || action === "sample" || action === "clear") return { type, action };
      break;
    }
    case "deploymentTask": {
      const { operation } = raw as Record<string, unknown>;
      if (operation === "check" || operation === "deploy" || operation === "run" || operation === "verify")
        return { type, operation };
      break;
    }
    case "member":
    case "profile":
      if (typeof name === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(name)) return { type, name };
      break;
    case "environment":
      if (name === undefined) return { type };
      if (typeof name === "string" && name.length > 0 && name.length <= 256) return { type, name };
      break;
    case "inspect":
      if (isDeviceId(deviceId)) return { type, deviceId };
      break;
    case "cancel":
      if (typeof id === "string" && id.length > 0 && id.length <= 64) return { type, id };
      break;
    case "scenario":
      if (isScenario(scenario)) return { type, scenario };
      break;
    case "tab":
      if (
        tab === "plan" ||
        tab === "dependencies" ||
        tab === "configuration" ||
        tab === "execution" ||
        tab === "device"
      )
        return { type, tab };
      break;
    case "tasks":
      if (isSelection(tasks)) return { type, tasks };
      break;
    case "openYaml":
      if (
        typeof revision === "number" &&
        Number.isSafeInteger(revision) &&
        (path === undefined || typeof path === "string")
      )
        return { type, revision, path };
  }
}
