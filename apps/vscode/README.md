# JetAnvil for VS Code

Inspect a Jetson environment, plan a deployment and rehearse its tasks on your Ubuntu workstation. JetAnvil bundles a JetPack 6.2.1 registry snapshot, Debian package facts, and a YOLOv8 ONNX example for Orin Nano 8GB with TensorRT FP16. Desktop VS Code 1.150 or later provides the runtime for planning and rehearsal.

## Inspect a device

1. Choose **JetAnvil: Open YOLOv8 Example**, open **Device** and click **Discover devices**. Device inspection requires Linux with Python 3.10 or newer at `/usr/bin/python3`. A connected Jetson is optional.
2. Choose **Inspect** on **Local host** to read the VS Code workspace host. In Remote SSH this is the remote machine. The Runner reads Linux system information, installed packages and selected Provider files. It does not scan the network or execute project code. An amd64 workstation will be blocked for the arm64 project. Restricted Mode hides the local host.
3. Inspect **Orin Nano 8GB sample** for a simulated matching target. Compare both environments in **Environment match**. Select an environment, then **Inspect dependencies** for its full package plan. Expand **Capability evidence** to compare library paths, versions and SHA-256 digests.
4. Use **Refresh** to capture a new snapshot. Changing the selected environment reuses the same snapshot. **Cancel** stops the probe. Observations stay in memory and cannot initiate a deployment. Use **Change input** to switch back to a rehearsal scenario.

The optional `python3-apt` adapter compares local arm64 versions and virtual packages outside the bundled snapshot. Missing facts can block resolution. File evidence alone cannot establish model or Engine compatibility. Only the unchanged simulated example assumes a compatible Engine.

## Try a local rehearsal

1. Open the Command Palette and choose **JetAnvil: Open YOLOv8 Example**. The initial scenario assumes the release packages are already installed. The development plan adds 6 packages and reuses 39.
2. Select a task in **Project Tasks** to preview its prerequisites. Choose **Run Local Rehearsal** to start. **Show Execution Log** opens the live output. Use **Cancel Rehearsal** to stop an active run.
3. Switch to **orin-nano-release**. This environment reuses a compatible engine and omits Build. Preview Deploy, then rehearse it to compare the two task sequences.
4. Choose **Repeat deployment** to inspect skipped work. Choose **Model changed** to see the development rebuild and the release environment's engine compatibility check.
5. In **Inspect**, review the dependencies or jump from **Configuration Sources** to the declaration in jetanvil.yaml.

Local rehearsals launch bundled processes in a temporary directory on the VS Code workspace host. They use simulated package and artifact data. The extension leaves installed packages and project files unchanged. It performs no SSH connection, TensorRT engine compilation, or model inference.

## Open your own project

Open a folder containing jetanvil.yaml. If it contains multiple projects, use **JetAnvil: Select Project Configuration**. The preview includes unsaved YAML edits. JetAnvil remembers your selected environment in workspace state.

**JetAnvil: Select Simulation or Import Inventory** lets you choose the input for a preview. Only simulated scenarios can run a local rehearsal. In Restricted Mode, the built-in example can run independently of workspace files. Rehearsing your own project and importing files require a trusted workspace.

For a device-specific preview, import a device inventory. Reopen the input selector to add artifact digests, success receipts or Debian package facts for that environment. Imported snapshots stay in memory. Import them again after changing the project or its YAML.

Extension ID · `jetanvil.jetanvil`
