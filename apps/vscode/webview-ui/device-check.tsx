import { useEffect, useLayoutEffect, useRef } from "react";
import type { CheckAction, CheckItemView, CheckView, ViewMessage, ViewState } from "../src/protocol.ts";
import { openItems, setupPending } from "../src/sidebar.ts";
import { DiscoveryControl } from "./device.tsx";
import { NextStep } from "./next-step.tsx";
import { WorkspaceHeader } from "./workspace-header.tsx";

type Send = (message: ViewMessage) => void;
type Act = (action: CheckAction, item?: string, index?: number) => () => void;
const tones = { ok: "succeeded", info: "info", warning: "warning", error: "failed", muted: "muted" } as const;

type Step = {
  tone: (typeof tones)[keyof typeof tones];
  title: string;
  text?: string;
  /** Missing when only the user can answer, further down on the page. */
  main?: [label: string, run: () => void];
  more?: [label: string, run: () => void];
};

/** The first open item decides what the button at the top does, so that nobody has to look for it. */
function nextStep(state: ViewState, act: Act): Step | undefined {
  const { foundation } = state;
  const { view, error, stale, recovery, recheck, running } = foundation?.check ?? {};
  const host = state.ssh?.host ?? "the device";
  if (state.dirty) return;
  if (recovery && state.discovery?.allowed)
    return {
      tone: "warning",
      title: "A previous setup needs review",
      text: recovery,
      main: ["Review Pending Setup", act("recoverSetup")],
    };
  if (!state.ssh?.connected) return;
  if (error)
    return {
      tone: "failed",
      title: "The check could not finish",
      text: error,
      main: ["Check Again", act("run")],
    };
  if (!view)
    return {
      tone: "muted",
      title: "Not checked for " + host + " yet",
      text: "Reads your files, the Python that you choose, the device and the package list of PyPI. Nothing is installed or changed.",
      main: ["Check for Jetson", act("run")],
    };
  if (view.draft === "list")
    return {
      tone: "info",
      title: "The new requirements.txt is open beside this page",
      text:
        view.list && view.list !== "requirements.txt"
          ? "Your code and " + view.list + " stay as they are."
          : "Your code stays as it is.",
      main: ["Save File", act("saveList")],
      more: ["Discard", act("discard")],
    };
  if (view.draft === "project")
    return {
      tone: "info",
      title: "The new jetanvil.yaml is open beside this page",
      text:
        (view.packages.length ? "On " + host + " it asks for the versions below, from PyPI." : "") +
        (view.list ? " " + view.list + " stays as it is." : ""),
      main: ["Save to Project", act("saveProject")],
      more: ["Discard", act("discard")],
    };
  if (stale)
    return {
      tone: "warning",
      title: "The project changed after this check",
      main: ["Check Again", act("run")],
    };
  if (recheck && view.saved)
    return {
      tone: "info",
      title: "Connected to " + host + " again",
      text: "Check once more before setup. Packages that are already on the device are used again.",
      main: ["Check Again", act("run")],
    };
  // Afterwards this page follows the same next step as the others.
  const canSetup =
    foundation &&
    setupPending(
      foundation,
      foundation.explorer?.rows.find((row) => row.active),
    ) &&
    view.saved &&
    !running &&
    state.discovery?.allowed &&
    state.ssh.host === view.host;
  const [first, ...rest] = openItems(state.foundation?.check);
  if (first) {
    const { tried, steps, actions } = first;
    // Setting something aside is a choice, never the recommendation.
    const button =
      (tried && steps?.at(-1)?.actions[0]) ||
      steps?.[0]?.actions[0] ||
      actions?.find(({ action }) => action !== "leaveOut");
    const count = rest.length + 1;
    return {
      tone: "warning",
      title: (count === 1 ? "1 thing needs" : count + " things need") + " you before this can run on " + host,
      text: button ? "Nothing has been changed on the device." : "Answer below: " + first.title + ".",
      ...(button && { main: [button.label, act(button.action, first.id)] }),
      // A missing manual SDK may only affect some launch modes, such as using a live camera.
      ...(canSetup &&
        [first, ...rest].every((item) => item.id.startsWith("sdk:")) && {
          more: ["Set Up and Run…", act("setup")],
        }),
    };
  }
  if (!view.saved)
    return {
      tone: "info",
      title: "Everything is clear for " + host,
      text: view.packages.length
        ? "Save the result, and JetAnvil asks for exactly these versions there."
        : "Save the result, and the project uses what this device has.",
      main: ["Save to Project…", act("project")],
    };
  if (canSetup)
    return {
      tone: "succeeded",
      title: "Ready to review setup on " + host,
      text: "Review Python packages, deployment and launch together. Nothing changes until you confirm.",
      main: ["Set Up and Run…", act("setup")],
    };
}

function Item({ item, disabled, act }: { item: CheckItemView; disabled: boolean; act: Act }) {
  const buttons = (actions: NonNullable<CheckItemView["actions"]>, look: string) =>
    actions.map(({ action, label }) => (
      <button key={label} className={look} disabled={disabled} onClick={act(action, item.id)}>
        {label}
      </button>
    ));
  return (
    <li className={item.done ? "done" : undefined}>
      <div className="row">
        <span className={"status " + tones[item.tone]}>
          <strong>{item.title}</strong>
        </span>
        {item.done && item.actions && <span className="controls">{buttons(item.actions, "link")}</span>}
      </div>
      {item.text && <p>{item.text}</p>}
      {!!item.rows?.length && (
        <ul className="check-rows">
          {item.rows.map(({ name, at, note }, index) => (
            <li key={index}>
              <code>{name}</code>
              {at && (
                <button
                  className="link"
                  disabled={disabled}
                  title={"Open " + at}
                  onClick={act("open", item.id, index)}
                >
                  {at}
                </button>
              )}
              {note && <span className="muted">{note}</span>}
            </li>
          ))}
        </ul>
      )}
      {item.steps && (
        <ol>
          {item.steps.map(({ text, actions }) => (
            <li key={text}>
              {text} {buttons(actions, "link")}
            </li>
          ))}
        </ol>
      )}
      {item.tried && (
        <p role="status">
          <span className="status failed">Tried on the device · {item.tried}</span>
        </p>
      )}
      {!item.done && item.actions && <div className="controls">{buttons(item.actions, "secondary")}</div>}
    </li>
  );
}

function Rows({ view, disabled, act }: { view: CheckView; disabled: boolean; act: Act }) {
  const { packages, present, libraries, host } = view;
  const state = ({ tone, state, why }: (typeof packages)[number]) => (
    <td data-column="Result">
      <span className={"status " + tones[tone]}>{state}</span>
      {why && <div className="muted">{why}</div>}
    </td>
  );
  const table = (rows: typeof packages) => (
    <table>
      <thead>
        <tr>
          <th scope="col">Python package</th>
          <th scope="col">This computer</th>
          <th scope="col">{host}</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((item) => (
          <tr key={item.name}>
            <th scope="row">{item.name}</th>
            <td data-column="This computer">{item.here ?? "—"}</td>
            <td data-column={host}>{item.there}</td>
            {state(item)}
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      {present && (
        <section aria-label="Packages of the device">
          <h2>{host} already has these</h2>
          {table(present)}
          <p className="muted">
            The program runs with them as they are. For the versions of this computer, write a list. The
            project then gets an environment of its own.{" "}
            {view.draft !== "list" && (
              <button className="link" disabled={disabled} onClick={act("list")}>
                Create requirements.txt…
              </button>
            )}
          </p>
        </section>
      )}
      {packages.length > 0 && (
        <section aria-label="Python packages">
          <h2>JetAnvil can install these</h2>
          {table(packages)}
          <p className="muted">
            {view.download &&
              `${view.download.size} to download in ${view.download.count} ${view.download.count === 1 ? "package" : "packages"}, with everything they need. `}
            They go into an environment of this project only, after you confirm it.
          </p>
        </section>
      )}
      {libraries.length > 0 && (
        <section aria-label="System packages">
          <h2>System packages for the build</h2>
          <table>
            <thead>
              <tr>
                <th scope="col">In CMakeLists.txt</th>
                <th scope="col">System package</th>
                <th scope="col">This computer</th>
                <th scope="col">{host}</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {libraries.map((item) => (
                <tr key={item.name}>
                  <th scope="row">{item.name}</th>
                  <td data-column="System package">
                    <code>{item.package}</code>
                  </td>
                  <td data-column="This computer">{item.here ?? "—"}</td>
                  <td data-column={host}>{item.there}</td>
                  {state(item)}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            All projects on the device share system packages. Name the missing ones under dependencies.build
            in jetanvil.yaml, then Device → System Packages can install them.
          </p>
        </section>
      )}
      {view.skipped && (
        <p className="muted">
          Not read because of their size or encoding: {view.skipped.slice(0, 5).join(", ")}
          {view.skipped.length > 5 && " and " + (view.skipped.length - 5) + " more"}. Check their imports
          yourself.
        </p>
      )}
    </>
  );
}

/** What the active project needs on the connected device. The host answers every question again itself. */
export function DeviceCheck({ state, send }: { state: ViewState; send: Send }) {
  const foundation = state.foundation!;
  const { explorer, alias, check } = foundation;
  const busy = !!state.discovery?.busy;
  const disabled = busy || state.loading;
  const act: Act = (action, item, index) => () =>
    send({
      type: "check",
      action,
      ...(item !== undefined && { item }),
      ...(index !== undefined && { index }),
    });
  const row = explorer?.rows.find((item) => item.active);
  const view = check?.view;
  const step = nextStep(state, act);
  const open = openItems(check).length;
  // The button for the next step is at the top, and the user can be anywhere on the page.
  useLayoutEffect(() => window.scrollTo({ top: 0 }), [check?.shown]);
  const before = useRef(open);
  useEffect(() => {
    if (before.current && !open) window.scrollTo({ top: 0, behavior: "smooth" });
    before.current = open;
  }, [open]);
  return (
    <main className="foundation device-check" id="device-check" tabIndex={-1}>
      <WorkspaceHeader state={state} view={foundation} send={send} title="Jetson Check" />
      {view && (
        <p className="muted">
          {[(alias ?? state.project) + " on " + view.host, ...view.facts].join(" · ")}
          {(view.python || view.list) && (
            <>
              {" · compared with "}
              <button
                className="link"
                title="Choose another Python"
                disabled={disabled}
                onClick={act("python")}
              >
                {view.python ?? "the list only"}
              </button>
            </>
          )}
        </p>
      )}
      {busy ? (
        <section className="next-step" aria-label="Current operation">
          <DiscoveryControl state={state} send={send} />
        </section>
      ) : step ? (
        <section className="next-step" aria-label="Next step">
          <div role="status">
            <strong className={"status " + step.tone}>{step.title}</strong>
            {step.text && <div className="muted">{step.text}</div>}
          </div>
          {(step.main || step.more) && (
            <div className="controls">
              {step.more && (
                <button className="secondary" disabled={disabled} onClick={step.more[1]}>
                  {step.more[0]}
                </button>
              )}
              {step.main && (
                <button className="primary" disabled={disabled} onClick={step.main[1]}>
                  {step.main[0]}
                </button>
              )}
            </div>
          )}
        </section>
      ) : (
        <NextStep state={state} view={foundation} row={row} disabled={disabled} send={send} />
      )}
      {check?.setupBlocked && !check.recovery && !check.recheck && !busy && (
        <p className="muted" role="status">
          <strong>Set Up and Run unavailable.</strong> {check.setupBlocked}
        </p>
      )}
      {view && (
        <>
          {view.items.length > 0 && (
            <section aria-label={open ? "Needs you" : "Checked"}>
              <h2>{open ? "Needs you" : "Checked"}</h2>
              <ul className="check-items">
                {view.items.map((item) => (
                  <Item
                    key={item.id}
                    item={item}
                    disabled={
                      disabled ||
                      (item.id.startsWith("visualization") && !!(check?.stale || view.draft || check?.error))
                    }
                    act={act}
                  />
                ))}
              </ul>
            </section>
          )}
          <Rows view={view} disabled={disabled} act={act} />
          <p className="controls">
            {view.saved && view.packages.length > 0 && row?.dependencies && (
              <button className="link" disabled={disabled} onClick={act("environment")}>
                Open Python Environment
              </button>
            )}
            {!busy && step?.main?.[0] !== "Check Again" && (
              <button className="link" disabled={disabled || !state.ssh?.connected} onClick={act("run")}>
                Check Again
              </button>
            )}
          </p>
        </>
      )}
    </main>
  );
}
