# Resolve Fusion checks

Use this note for native Fusion 3D shots. Work on a separate, recoverable timeline. Consult the live Resolve MCP help for graph, timeline, render and `.comp` export operations. Use native scripting or external rendering when it fits the treatment and the available tools cannot do the job. Keep the editable timeline, composition or source and verify what actually exports.

For a camera moving through layered artwork, one possible graph is a `Camera3D` and textured `ImagePlane3D` nodes feeding `Merge3D`, then `Renderer3D`, then `MediaOut`. Render a representative span to check the active camera, depth, cutout edges and alpha where required. A connected graph or parameter readback does not establish that the camera or imagery actually renders.

In one Resolve 21.2.1 test on Windows, a black render cleared after explicitly selecting the named `Camera3D` in `Renderer3D.CameraSelector`. If a similar graph renders black, check the active camera along with textures and output connections. Treat the selector as one diagnostic, not a universal fix.
