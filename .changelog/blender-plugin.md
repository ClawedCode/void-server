---
section: Added
---
- **Blender studio plugin** - New in-tree plugin `void-plugin-blender`. It renders bundled procedural scenes with the Blender already on your machine, headless: a toon character made of primitives on a simple armature rig (idle bob or wave, optional turntable), a bouncing shape with squash and stretch, and an extruded title. Each renders as a PNG still or an MP4 of up to 10 s at up to 1920 px and 30 fps, encoded with your ffmpeg.
  - **Look:** cel shading (EEVEE Shader to RGB with 2-5 bands, or Workbench flat) and inverted-hull outlines. The palette and the outline width are parameters.
  - **Safety:** Blender runs with fixed arguments (`--factory-startup --disable-autoexec`, a bundled script). Owner parameters only reach it in a JSON job file, which both the server and the script check against one schema.
  - **Jobs:** renders run one at a time and can be cancelled (this kills Blender's whole process tree). Frame progress shows on the page.
  - **Quality gates:** every result goes through the media quality gates. A video that fails flash safety is flagged and never served.
  - **Never installed for you:** Blender is detected (macOS app bundle, `PATH`, common Linux paths, or a path you set), not installed.
- **`media.check({ path })` for plugins** - The `media` capability can now run the quality gates on a PNG or video inside the plugin's own data directory: frame checks for a still; flash safety, score and sequence checks for a video. It never downloads ffmpeg.
