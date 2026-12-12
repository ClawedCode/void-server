# Headless studio: builds one of the bundled procedural scenes from primitives and renders it.
#
# Run by the plugin's server only as
#   blender -b --factory-startup -noaudio --disable-autoexec --python-exit-code 1 --python studio.py -- <job.json>
# This file is bundled with the plugin and never generated. The job file is the only input: it is read and
# validated (validate.py, against schema.json) before anything is built, and its values are used only as
# numbers, colours and a text body. Nothing loads a .blend file, and script auto-run stays off.
#
# Output goes next to the job file: still.png for a PNG still, frames/f_0001.png ... for a video (the server
# encodes the frames with ffmpeg), and result.json describing what was rendered. A refused job prints one
# "STUDIO_ERROR <reason>" line on stderr and exits with code 3.
import json
import math
import os
import sys
import warnings

import bmesh
import bpy
from mathutils import Matrix, Quaternion, Vector

# The plugin directory may be read-only, and nothing is cached next to the bundled scripts
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import validate  # noqa: E402  (bundled next to this file)

EXIT_REFUSED = 3
# use_nodes is deprecated from Blender 5 (always on) but still needed on 4.x
warnings.simplefilter("ignore", DeprecationWarning)


def fail(message):
    sys.stderr.write("STUDIO_ERROR %s\n" % message)
    sys.stderr.flush()
    sys.exit(EXIT_REFUSED)


def job_path_from_argv(argv):
    if "--" not in argv:
        fail("no job file: pass it after --")
    rest = argv[argv.index("--") + 1:]
    if len(rest) != 1:
        fail("pass exactly one job file after --")
    return rest[0]


# ---- colours and materials ----

def srgb_to_linear(channel):
    return channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4


def hex_rgb(value):
    return tuple(srgb_to_linear(int(value[i:i + 2], 16) / 255.0) for i in (1, 3, 5))


def scaled(rgb, factor):
    return tuple(min(1.0, c * factor) for c in rgb)


class Palette:
    def __init__(self, params):
        self.look = params["look"]
        self.shades = params["shades"]
        self.base = hex_rgb(params["baseColor"])
        self.accent = hex_rgb(params["accentColor"])
        self.background = hex_rgb(params["backgroundColor"])
        self.outline_color = hex_rgb(params["outlineColor"])
        self.outline_width = params["outlineWidth"]
        self.cache = {}

    def material(self, name, rgb):
        if name in self.cache:
            return self.cache[name]
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (*rgb, 1.0)
        if self.look == "toon":
            toon_nodes(mat, rgb, self.shades)
        self.cache[name] = mat
        return mat

    def outline_material(self):
        if "outline" in self.cache:
            return self.cache["outline"]
        mat = bpy.data.materials.new("outline")
        mat.diffuse_color = (*self.outline_color, 1.0)
        mat.use_backface_culling = True
        if hasattr(mat, "shadow_method"):
            mat.shadow_method = "NONE"
        mat.use_nodes = True
        nodes = mat.node_tree.nodes
        nodes.clear()
        emission = nodes.new("ShaderNodeEmission")
        emission.inputs["Color"].default_value = (*self.outline_color, 1.0)
        output = nodes.new("ShaderNodeOutputMaterial")
        mat.node_tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])
        self.cache["outline"] = mat
        return mat


def toon_nodes(mat, rgb, shades):
    # Diffuse lighting -> Shader to RGB -> a constant colour ramp of `shades` bands -> emission (cel shading)
    mat.use_nodes = True
    tree = mat.node_tree
    nodes = tree.nodes
    nodes.clear()
    diffuse = nodes.new("ShaderNodeBsdfDiffuse")
    to_rgb = nodes.new("ShaderNodeShaderToRGB")
    ramp = nodes.new("ShaderNodeValToRGB")
    emission = nodes.new("ShaderNodeEmission")
    output = nodes.new("ShaderNodeOutputMaterial")
    ramp.color_ramp.interpolation = "CONSTANT"
    elements = ramp.color_ramp.elements
    while len(elements) < shades:
        elements.new(0.5)
    for index in range(shades):
        level = 0.5 + 0.5 * index / (shades - 1)
        elements[index].position = 0.0 if index == 0 else 0.12 + 0.33 * (index - 1) / max(1, shades - 2)
        elements[index].color = (*scaled(rgb, level), 1.0)
    tree.links.new(diffuse.outputs["BSDF"], to_rgb.inputs["Shader"])
    tree.links.new(to_rgb.outputs["Color"], ramp.inputs["Fac"])
    tree.links.new(ramp.outputs["Color"], emission.inputs["Color"])
    tree.links.new(emission.outputs["Emission"], output.inputs["Surface"])


def dress(obj, palette, rgb, name, smooth=True):
    # The toon material, plus an inverted-hull outline as a child object: a copy of the mesh pushed out
    # along its normals with the faces reversed, so only its back faces (culled at the front) show as a rim.
    # The hull casts no shadow, or it would shade the whole object it encloses.
    obj.data.materials.clear()
    obj.data.materials.append(palette.material(name, rgb))
    if smooth:
        for polygon in obj.data.polygons:
            polygon.use_smooth = True
    if palette.outline_width <= 0:
        return obj
    mesh = obj.data.copy()
    shell = bmesh.new()
    shell.from_mesh(mesh)
    shell.normal_update()
    width = palette.outline_width * 0.012
    for vertex in shell.verts:
        vertex.co += vertex.normal * width
    bmesh.ops.reverse_faces(shell, faces=list(shell.faces))
    shell.to_mesh(mesh)
    shell.free()
    mesh.materials.clear()
    mesh.materials.append(palette.outline_material())
    hull = bpy.data.objects.new(obj.name + "-outline", mesh)
    hull.visible_shadow = False
    bpy.context.scene.collection.objects.link(hull)
    hull.parent = obj
    return obj


# ---- scene setup ----

def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)


def set_engine(scene, look):
    # The toon look needs EEVEE (Shader to RGB); without it the scene renders flat with Workbench
    candidates = ["BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"] if look == "toon" else []
    for engine in candidates + ["BLENDER_WORKBENCH"]:
        try:
            scene.render.engine = engine
            return engine
        except TypeError:
            continue
    fail("this Blender has neither EEVEE nor Workbench")


def setup_render(scene, params, palette):
    engine = set_engine(scene, params["look"])
    render = scene.render
    render.resolution_x = params["width"]
    render.resolution_y = params["height"]
    render.resolution_percentage = 100
    render.fps = params["fps"]
    render.image_settings.file_format = "PNG"
    render.image_settings.color_mode = "RGB"
    render.film_transparent = False
    render.use_freestyle = False
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    if engine == "BLENDER_WORKBENCH":
        shading = scene.display.shading
        shading.light = "FLAT"
        shading.color_type = "MATERIAL"
        shading.show_backface_culling = True
        shading.background_type = "VIEWPORT"
        shading.background_color = palette.background
    else:
        scene.eevee.taa_render_samples = 16
    scene.world = studio_world(palette)
    return engine


def studio_world(palette):
    # The camera sees the exact background colour; lighting only gets a dim ambient, so the sun's
    # light and shadow drive the toon bands
    world = bpy.data.worlds.new("studio")
    world.color = palette.background
    world.use_nodes = True
    tree = world.node_tree
    nodes = tree.nodes
    nodes.clear()
    seen = nodes.new("ShaderNodeBackground")
    seen.inputs["Color"].default_value = (*palette.background, 1.0)
    ambient = nodes.new("ShaderNodeBackground")
    ambient.inputs["Color"].default_value = (*palette.background, 1.0)
    ambient.inputs["Strength"].default_value = 0.15
    path = nodes.new("ShaderNodeLightPath")
    mix = nodes.new("ShaderNodeMixShader")
    output = nodes.new("ShaderNodeOutputWorld")
    tree.links.new(path.outputs["Is Camera Ray"], mix.inputs["Fac"])
    tree.links.new(ambient.outputs["Background"], mix.inputs[1])
    tree.links.new(seen.outputs["Background"], mix.inputs[2])
    tree.links.new(mix.outputs["Shader"], output.inputs["Surface"])
    return world


def add_camera(scene, params, target, size, elevation=0.15):
    # A 50 mm lens on the 36 mm sensor (which spans the longer side), far enough back that a box of
    # size (width, height) around target fits the frame with a margin, looking slightly down
    aspect = params["width"] / params["height"]
    half_x = math.atan(18 * min(1.0, aspect) / 50)
    half_y = math.atan(18 * min(1.0, 1 / aspect) / 50)
    distance = 1.2 * max(size[0] / 2 / math.tan(half_x), size[1] / 2 / math.tan(half_y))
    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    camera.data.lens = 50
    camera.data.sensor_fit = "AUTO"
    camera.location = Vector(target) + Vector((0, -math.cos(elevation), math.sin(elevation))) * distance
    direction = Vector(target) - camera.location
    camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(camera)
    scene.camera = camera
    return camera


def add_sun(scene):
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 4.0
    sun.rotation_euler = (math.radians(45), math.radians(0), math.radians(-40))
    scene.collection.objects.link(sun)


def link(scene, obj):
    if not obj.users_collection:
        scene.collection.objects.link(obj)
    return obj


def primitive(kind, **kwargs):
    adders = {
        "sphere": lambda: bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, **kwargs),
        "cube": lambda: bpy.ops.mesh.primitive_cube_add(**kwargs),
        "cone": lambda: bpy.ops.mesh.primitive_cone_add(vertices=32, **kwargs),
        "cylinder": lambda: bpy.ops.mesh.primitive_cylinder_add(vertices=24, **kwargs),
        "torus": lambda: bpy.ops.mesh.primitive_torus_add(**kwargs),
        "monkey": lambda: bpy.ops.mesh.primitive_monkey_add(**kwargs),
        "circle": lambda: bpy.ops.mesh.primitive_circle_add(vertices=64, fill_type="NGON", **kwargs),
    }
    adders[kind]()
    return bpy.context.active_object


def add_floor(scene, palette, radius=40.0):
    floor = primitive("circle", radius=radius, location=(0, 0, 0))
    # The background colour pulled 30% toward the outline colour: the floor reads as ground, not as sky
    tone = tuple(b + (o - b) * 0.3 for b, o in zip(palette.background, palette.outline_color))
    floor.data.materials.append(palette.material("floor", tone))
    return link(scene, floor)


# ---- scenes ----

def frame_time(frame, frames):
    # 0 at the first frame, approaching 1 at the last, so a loop closes without a repeated frame
    return (frame - 1) / frames


def build_character(scene, params, palette, frames):
    rig_data = bpy.data.armatures.new("rig")
    rig = bpy.data.objects.new("rig", rig_data)
    link(scene, rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    bones = {}
    for name, head, tail, parent in [
        ("root", (0, 0, 0), (0, 0, 0.3), None),
        ("body", (0, 0, 0.3), (0, 0, 1.15), "root"),
        ("head", (0, 0, 1.15), (0, 0, 1.6), "body"),
        ("arm.L", (0.42, 0, 1.0), (0.62, 0, 0.62), "body"),
        ("arm.R", (-0.42, 0, 1.0), (-0.62, 0, 0.62), "body"),
    ]:
        bone = rig_data.edit_bones.new(name)
        bone.head, bone.tail = head, tail
        if parent:
            bone.parent = bones[parent]
        bones[name] = bone
    bpy.ops.object.mode_set(mode="OBJECT")

    def attach(obj, bone_name):
        bone = rig_data.bones[bone_name]
        world = obj.matrix_world.copy()
        obj.parent = rig
        obj.parent_type = "BONE"
        obj.parent_bone = bone_name
        parent_matrix = rig.matrix_world @ bone.matrix_local @ Matrix.Translation((0, bone.length, 0))
        obj.matrix_parent_inverse = parent_matrix.inverted()
        obj.matrix_world = world
        return obj

    body = dress(primitive("sphere", radius=0.5, location=(0, 0, 0.72)), palette, palette.base, "base")
    body.scale = (0.9, 0.78, 1.05)
    head = dress(primitive("sphere", radius=0.4, location=(0, 0, 1.52)), palette, palette.base, "base")
    eyes = [dress(primitive("sphere", radius=0.06, location=(x, -0.35, 1.6)), palette, palette.outline_color, "eye") for x in (-0.14, 0.14)]
    ears = [dress(primitive("cone", radius1=0.13, depth=0.3, location=(x, 0, 1.92)), palette, palette.accent, "accent") for x in (-0.22, 0.22)]
    feet = [dress(primitive("sphere", radius=0.16, location=(x, -0.05, 0.1)), palette, palette.accent, "accent") for x in (-0.22, 0.22)]
    for foot in feet:
        foot.scale = (1, 1.3, 0.6)
    arms = {}
    for side, x in (("L", 1), ("R", -1)):
        arm = dress(primitive("cylinder", radius=0.08, depth=0.44, location=(0.52 * x, 0, 0.81)), palette, palette.base, "base")
        arm.rotation_euler = (0, math.radians(-28 * x), 0)
        hand = dress(primitive("sphere", radius=0.11, location=(0.63 * x, 0, 0.6)), palette, palette.accent, "accent")
        arms[side] = (arm, hand)
    for obj in (body, *feet):
        link(scene, obj)
    bpy.context.view_layer.update()
    attach(body, "body")
    attach(head, "head")
    for obj in eyes + ears:
        attach(obj, "head")
    for foot in feet:
        attach(foot, "root")
    for side, parts in arms.items():
        for obj in parts:
            attach(obj, "arm." + side)
    add_floor(scene, palette)

    pose = rig.pose.bones
    # Every bone turns about the axis facing the camera (world Y), expressed in the bone's rest frame
    facing = {}
    for bone in pose:
        bone.rotation_mode = "QUATERNION"
        facing[bone.name] = rig_data.bones[bone.name].matrix_local.to_3x3().inverted() @ Vector((0, 1, 0))

    def turn(name, degrees):
        pose[name].rotation_quaternion = Quaternion(facing[name], math.radians(degrees))

    cycles = max(1, round(params["durationSec"]))
    for frame in range(1, frames + 1):
        t = frame_time(frame, frames)
        phase = 2 * math.pi * cycles * t
        pose["root"].location = (0, 0.04 * (1 - math.cos(phase)), 0)
        turn("body", 4 * math.sin(phase))
        turn("head", -6 * math.sin(phase + 1.0))
        turn("arm.L", -8 * math.sin(phase))
        if params["action"] == "wave":
            turn("arm.R", 125 + 22 * math.sin(2 * phase))
        else:
            turn("arm.R", 8 * math.sin(phase))
        for name in ("root", "body", "head", "arm.L", "arm.R"):
            pose[name].keyframe_insert("location", frame=frame)
            pose[name].keyframe_insert("rotation_quaternion", frame=frame)
        rig.rotation_euler = (0, 0, 2 * math.pi * t if params["turntable"] else math.radians(-20))
        rig.keyframe_insert("rotation_euler", frame=frame)
    add_camera(scene, params, (0, 0, 1.05), (1.8, 2.25))
    add_sun(scene)


def build_bounce(scene, params, palette, frames):
    sizes = {
        "sphere": {"radius": 0.45},
        "cube": {"size": 0.8},
        "cone": {"radius1": 0.5, "depth": 0.9},
        "torus": {"major_radius": 0.4, "minor_radius": 0.16},
        "monkey": {"size": 0.9},
    }
    shape = primitive(params["shape"], location=(0, 0, 0), **sizes[params["shape"]])
    if params["shape"] == "torus":
        shape.data.transform(Matrix.Rotation(math.radians(90), 4, "X"))  # stand the ring up
    # Bottom of the shape at its origin, so squash keeps it on the floor
    lowest = min(v.co.z for v in shape.data.vertices)
    for vertex in shape.data.vertices:
        vertex.co.z -= lowest
    dress(shape, palette, palette.base, "base", smooth=params["shape"] != "cube")
    add_floor(scene, palette)
    height = 1.1
    for frame in range(1, frames + 1):
        t = frame_time(frame, frames)
        p = (params["bounces"] * t) % 1.0
        lift = 4 * height * p * (1 - p)
        squash = params["squash"] * max(0.0, 1 - lift / 0.35)
        shape.location = (0, 0, lift)
        shape.scale = (1 + squash / 2, 1 + squash / 2, 1 - squash)
        shape.rotation_euler = (0, 0, 2 * math.pi * t)
        shape.keyframe_insert("location", frame=frame)
        shape.keyframe_insert("scale", frame=frame)
        shape.keyframe_insert("rotation_euler", frame=frame)
    add_camera(scene, params, (0, 0, 0.95), (1.8, 2.5))
    add_sun(scene)


def build_title(scene, params, palette, frames):
    curve = bpy.data.curves.new("title", "FONT")
    curve.body = params["text"]
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    curve.extrude = params["extrude"]
    curve.bevel_depth = 0.015
    curve.resolution_u = 6
    holder = bpy.data.objects.new("title-curve", curve)
    link(scene, holder)
    bpy.context.view_layer.update()
    mesh = bpy.data.meshes.new_from_object(holder.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(holder, do_unlink=True)
    title = link(scene, bpy.data.objects.new("title", mesh))
    dress(title, palette, palette.base, "base", smooth=False)
    title.rotation_euler = (math.radians(90), 0, 0)
    bpy.context.view_layer.update()
    width = max(title.dimensions.x, 1.0) + params["extrude"]
    for frame in range(1, frames + 1):
        t = frame_time(frame, frames)
        z = 0.0
        turn = math.radians(12) * math.sin(2 * math.pi * t)
        if params["motion"] == "spin":
            turn = 2 * math.pi * t
        elif params["motion"] == "rise":
            ease = min(1.0, t / 0.5)
            z = -1.2 * (1 - ease) ** 3
            turn = 0.0
        title.location = (0, 0, z)
        title.rotation_euler = (math.radians(90), 0, turn)
        title.keyframe_insert("location", frame=frame)
        title.keyframe_insert("rotation_euler", frame=frame)
    add_camera(scene, params, (0, 0, 0), (width, 1.6), elevation=0.08)
    add_sun(scene)


SCENES = {"character": build_character, "bounce": build_bounce, "title": build_title}


def main():
    try:
        schema = validate.load_schema()
        job_path = job_path_from_argv(sys.argv)
        job = validate.read_job(job_path, schema)
    except validate.JobError as err:
        fail(str(err))
    bpy.context.preferences.filepaths.use_scripts_auto_execute = False
    params = job["params"]
    out_dir = os.path.dirname(job_path)
    frames = validate.frame_count(params)

    clear_scene()
    scene = bpy.context.scene
    palette = Palette(params)
    engine = setup_render(scene, params, palette)
    scene.frame_start = 1
    scene.frame_end = frames
    SCENES[job["scene"]](scene, params, palette, frames)

    if params["output"] == "png":
        frame = min(frames, 1 + int(math.floor(params["atSec"] * params["fps"] + 0.5)))
        scene.frame_set(frame)
        scene.render.filepath = os.path.join(out_dir, "still.png")
        bpy.ops.render.render(write_still=True)
        rendered = 1
    else:
        os.makedirs(os.path.join(out_dir, "frames"), exist_ok=True)
        scene.render.filepath = os.path.join(out_dir, "frames", "f_####")
        print("STUDIO_FRAMES %d" % frames, flush=True)
        bpy.ops.render.render(animation=True)
        rendered = frames

    result = {"scene": job["scene"], "engine": engine, "frames": rendered, "blender": bpy.app.version_string}
    with open(os.path.join(out_dir, "result.json"), "w", encoding="utf-8") as handle:
        json.dump(result, handle)
    print("STUDIO_DONE %s %d" % (engine, rendered), flush=True)


if __name__ == "__main__":
    main()
