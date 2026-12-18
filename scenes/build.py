"""Builds the three FrameMesh demo scenes (SPEC §8.4) procedurally, with no external assets.

Run: blender -b --factory-startup --python scenes/build.py
Output: scenes/<scene_id>.blend. Keep the SCENES numbers equal to DEMO_SCENES (packages/protocol/src/constants.ts).
"""
import math
import os
import random

import bpy

OUT = os.path.dirname(os.path.abspath(__file__))
SCENES = {  # scene_id: (width, height, spp, frames)
    "neon-fiber-crystal": (384, 216, 12, 48),
    "architectural-loft": (384, 216, 11, 48),
    "low-poly-cyber-rover": (384, 216, 20, 48),
}


# ---------- shared helpers ----------
def reset(width, height, spp, frames):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.edit.keyframe_new_interpolation_type = "LINEAR"
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    c = sc.cycles
    c.device = "CPU"
    c.samples = spp
    c.use_denoising = False
    c.use_adaptive_sampling = False
    c.seed = 7
    c.use_animated_seed = False
    c.max_bounces = 3
    c.diffuse_bounces = 1
    c.glossy_bounces = 2
    c.transmission_bounces = 0
    c.caustics_reflective = c.caustics_refractive = False
    sc.render.resolution_x, sc.render.resolution_y = width, height
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = "PNG"
    sc.render.fps = 24
    for n in dir(sc.render):  # use_stamp*: no tEXt metadata (path, date) in the PNG
        if n.startswith("use_stamp"):
            setattr(sc.render, n, False)
    sc.frame_start, sc.frame_end = 1, frames
    sc.view_settings.view_transform = "Standard"
    return sc


def world(color, strength):
    w = bpy.data.worlds.new("W")
    w.use_nodes = True
    bg = w.node_tree.nodes["Background"]
    bg.inputs[0].default_value = (*color, 1)
    bg.inputs[1].default_value = strength
    bpy.context.scene.world = w


def mat(name, color=(0.8, 0.8, 0.8), rough=0.5, metal=0.0, emit=None, strength=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit:
        b.inputs["Emission Color"].default_value = (*emit, 1)
        b.inputs["Emission Strength"].default_value = strength
    return m


def tex_mat(name, kind, scale, c1, c2, rough=0.5, metal=0.0, bump=0.3, **kw):
    """Material with a procedural texture (noise/voronoi/brick/wave): colour c1->c2 and bump."""
    m = mat(name, rough=rough, metal=metal)
    nt, b = m.node_tree, m.node_tree.nodes["Principled BSDF"]
    t = nt.nodes.new(f"ShaderNodeTex{kind}")
    t.inputs["Scale"].default_value = scale
    for k, v in kw.items():
        if k in t.inputs:
            t.inputs[k].default_value = v
        else:
            setattr(t, k, v)
    nt.links.new(nt.nodes.new("ShaderNodeTexCoord").outputs["Object"], t.inputs["Vector"])
    ramp = nt.nodes.new("ShaderNodeMixRGB")
    ramp.inputs[1].default_value = (*c1, 1)
    ramp.inputs[2].default_value = (*c2, 1)
    fac = t.outputs.get("Fac") or t.outputs.get("Distance")
    nt.links.new(fac, ramp.inputs[0])
    nt.links.new(ramp.outputs[0], b.inputs["Base Color"])
    bm = nt.nodes.new("ShaderNodeBump")
    bm.inputs["Strength"].default_value = bump
    nt.links.new(fac, bm.inputs["Height"])
    nt.links.new(bm.outputs[0], b.inputs["Normal"])
    return m


def obj(o, material=None, smooth=True):
    if material:
        o.data.materials.append(material)
    if smooth:
        bpy.ops.object.shade_smooth()
    return o


def key(o, frame, **props):
    for attr, v in props.items():
        setattr(o, attr, v)
        o.keyframe_insert(attr, frame=frame)


def camera(loc, target=(0, 0, 0), lens=35):
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    bpy.context.collection.objects.link(cam)
    cam.data.lens = lens
    cam.location = loc
    tr = cam.constraints.new("TRACK_TO")
    tgt = bpy.data.objects.new("Target", None)
    bpy.context.collection.objects.link(tgt)
    tgt.location = target
    tr.target, tr.track_axis, tr.up_axis = tgt, "TRACK_NEGATIVE_Z", "UP_Y"
    bpy.context.scene.camera = cam
    return cam, tgt


def orbit(cam, frames, radius, height, a0, a1):
    """Camera along an arc: one key per frame."""
    for f in range(1, frames + 1):
        a = a0 + (a1 - a0) * (f - 1) / (frames - 1)
        key(cam, f, location=(radius * math.cos(a), radius * math.sin(a), height))


def light(kind, loc, energy, color=(1, 1, 1), size=1.0, rot=(0, 0, 0)):
    ld = bpy.data.lights.new("L", kind)
    ld.energy, ld.color = energy, color
    if kind == "AREA":
        ld.size = size
    lo = bpy.data.objects.new("L", ld)
    lo.location, lo.rotation_euler = loc, rot
    bpy.context.collection.objects.link(lo)
    return lo


def save(sid):
    path = os.path.join(OUT, f"{sid}.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
    print("saved", path, os.path.getsize(path))


# ---------- scene 1: Neon Fiber Crystal ----------
def neon_fiber_crystal(sid):
    w, h, spp, frames = SCENES[sid]
    reset(w, h, spp, frames)
    world((0.01, 0.012, 0.03), 0.4)
    rnd = random.Random(1)
    bpy.ops.mesh.primitive_plane_add(size=40)
    obj(bpy.context.object, tex_mat("Floor", "Voronoi", 1.2, (0.02, 0.02, 0.04), (0.12, 0.13, 0.2),
                                    rough=0.12, metal=0.6, bump=0.4), smooth=False)
    crystal = mat("Crystal", (0.1, 0.5, 0.9), rough=0.05, metal=0.9)
    neons = [mat(f"Neon{i}", (0, 0, 0), emit=c, strength=4) for i, c in
             enumerate([(0.1, 0.9, 1.0), (1.0, 0.1, 0.8), (0.5, 1.0, 0.2)])]
    # crystal cluster: elongated prisms
    cluster = bpy.data.objects.new("Cluster", None)
    bpy.context.collection.objects.link(cluster)
    for i in range(10):
        a, tilt = rnd.uniform(0, 2 * math.pi), rnd.uniform(0.0, 0.7)
        hh = rnd.uniform(2.5, 5.0)
        bpy.ops.mesh.primitive_cone_add(vertices=6, radius1=rnd.uniform(0.4, 0.8), radius2=0.02, depth=hh,
                                        location=(0.35 * math.cos(a), 0.35 * math.sin(a), hh / 2),
                                        rotation=(tilt * math.sin(a), -tilt * math.cos(a), a))
        o = obj(bpy.context.object, crystal, smooth=False)
        o.parent = cluster
    # neon fibres: thin torus arcs around the cluster
    fibers = []
    for i in range(12):
        r = rnd.uniform(1.6, 3.4)
        bpy.ops.mesh.primitive_torus_add(major_radius=r, minor_radius=0.05, major_segments=48, minor_segments=5,
                                         location=(0, 0, rnd.uniform(0.3, 2.6)),
                                         rotation=(rnd.uniform(0, 1.0), rnd.uniform(0, 1.0), rnd.uniform(0, 6.28)))
        o = obj(bpy.context.object, neons[i % 3], smooth=False)
        fibers.append((o, rnd.choice([-1, 1]) * rnd.uniform(0.5, 1.0), o.rotation_euler[2]))
    for f in (1, frames):
        t = (f - 1) / (frames - 1)
        key(cluster, f, rotation_euler=(0, 0, t * math.pi / 2))
        for o, sp, z0 in fibers:
            key(o, f, rotation_euler=(o.rotation_euler[0], o.rotation_euler[1], z0 + sp * t * math.pi))
    cam, _ = camera((6, 0, 2.2), (0, 0, 1.4), 28)
    orbit(cam, frames, 9.0, 2.8, 0.2, 0.2 + math.pi * 0.6)
    light("AREA", (3, -3, 6), 600, (0.5, 0.7, 1.0), size=4, rot=(0.4, 0.4, 0))
    save(sid)


# ---------- scene 2: Architectural Loft ----------
def architectural_loft(sid):
    w, h, spp, frames = SCENES[sid]
    reset(w, h, spp, frames)
    world((0.6, 0.7, 0.9), 0.8)
    brick = mat("Brick", rough=0.8)
    nt, b = brick.node_tree, brick.node_tree.nodes["Principled BSDF"]
    t = nt.nodes.new("ShaderNodeTexBrick")
    t.inputs["Scale"].default_value = 1.2
    mp = nt.nodes.new("ShaderNodeMapping")  # put the brick in the XZ plane (the wall faces Y)
    mp.inputs["Rotation"].default_value = (math.pi / 2, 0, 0)
    nt.links.new(nt.nodes.new("ShaderNodeTexCoord").outputs["Object"], mp.inputs["Vector"])
    nt.links.new(mp.outputs[0], t.inputs["Vector"])
    t.inputs["Mortar Size"].default_value = 0.05
    t.inputs["Color1"].default_value = (0.7, 0.25, 0.14, 1)
    t.inputs["Color2"].default_value = (0.5, 0.15, 0.09, 1)
    t.inputs["Mortar"].default_value = (0.6, 0.57, 0.5, 1)
    nt.links.new(t.outputs["Color"], b.inputs["Base Color"])
    bm = nt.nodes.new("ShaderNodeBump")
    nt.links.new(t.outputs["Fac"], bm.inputs["Height"])
    nt.links.new(bm.outputs[0], b.inputs["Normal"])
    wood = tex_mat("Wood", "Wave", 4.0, (0.35, 0.2, 0.09), (0.55, 0.34, 0.16), rough=0.35, bump=0.1,
                   wave_type="BANDS", bands_direction="Y")
    concrete = tex_mat("Concrete", "Noise", 2.0, (0.35, 0.35, 0.36), (0.55, 0.55, 0.56), rough=0.9, bump=0.2)
    steel = mat("Steel", (0.7, 0.72, 0.75), rough=0.25, metal=1.0)
    fabric = mat("Sofa", (0.12, 0.2, 0.3), rough=0.9)
    warm = mat("Lamp", (0, 0, 0), emit=(1.0, 0.7, 0.4), strength=20)

    def box(loc, size, m, rot=(0, 0, 0)):
        bpy.ops.mesh.primitive_cube_add(location=loc, rotation=rot, scale=(size[0] / 2, size[1] / 2, size[2] / 2))
        bpy.ops.object.transform_apply(scale=True)  # texture coordinates in metres
        return obj(bpy.context.object, m, smooth=False)

    box((0, 0, -0.05), (10, 8, 0.1), wood)             # floor
    box((0, 4.05, 1.5), (10, 0.1, 3.2), brick)         # brick wall
    box((-5.05, 0, 1.5), (0.1, 8, 3.2), concrete)      # left wall
    box((0.0, 1.5, 0.22), (3.2, 1.1, 0.45), fabric)    # sofa
    box((0.0, 1.95, 0.7), (3.2, 0.25, 0.55), fabric)
    box((0.0, -0.3, 0.2), (1.6, 0.9, 0.04), steel)     # coffee table
    for dx in (-0.7, 0.7):
        for dy in (-0.6, 0.0):
            box((dx, dy, 0.1), (0.05, 0.05, 0.2), steel)
    for i in range(5):                                  # shelving
        box((-4.4, 1.0, 0.5 + i * 0.55), (0.5, 2.6, 0.04), steel)
    for i in range(3):                                  # pendant lamps
        bpy.ops.mesh.primitive_ico_sphere_add(radius=0.2, subdivisions=3, location=(-2 + i * 2, -0.5, 2.3))
        obj(bpy.context.object, warm)
    window = light("AREA", (6, -0.5, 1.8), 2200, (1.0, 0.92, 0.8), size=3.5, rot=(0, math.radians(-90), 0))
    key(window, 1, location=(6, -2.5, 1.8))
    key(window, frames, location=(6, 2.0, 1.8))
    window.data.shape = "RECTANGLE"
    window.data.size_y = 2.2
    cam, tgt = camera((-4, -3.4, 1.5), (0, 1.5, 1.0), 24)
    for f, loc, tl in ((1, (-4, -3.4, 1.5), (-2.5, 2.0, 1.0)), (frames, (4, -1.5, 1.7), (3, 3.5, 1.4))):
        key(cam, f, location=loc)
        key(tgt, f, location=tl)
    save(sid)


# ---------- scene 3: Low-Poly Cyber Rover ----------
def low_poly_cyber_rover(sid):
    w, h, spp, frames = SCENES[sid]
    reset(w, h, spp, frames)
    world((0.35, 0.15, 0.3), 0.8)
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=60, y_subdivisions=60, size=50)
    ter = bpy.context.object
    tex = bpy.data.textures.new("T", "CLOUDS")
    tex.noise_scale = 1.6
    d = ter.modifiers.new("D", "DISPLACE")
    d.texture, d.strength = tex, 1.6
    ter.data.materials.append(tex_mat("Sand", "Noise", 1.5, (0.55, 0.25, 0.3), (0.85, 0.5, 0.35), rough=0.9, bump=0.4))
    bpy.ops.object.shade_flat()
    body_m = mat("Body", (0.85, 0.85, 0.9), rough=0.35, metal=0.7)
    dark = mat("Dark", (0.05, 0.05, 0.07), rough=0.6)
    neon = mat("Neon", (0, 0, 0), emit=(0.0, 1.0, 0.9), strength=5)
    rover = bpy.data.objects.new("Rover", None)
    bpy.context.collection.objects.link(rover)

    def part(prim, m, parent=rover, **kw):
        getattr(bpy.ops.mesh, prim)(**kw)
        o = bpy.context.object
        obj(o, m, smooth=False)
        o.parent = parent
        return o

    part("primitive_cube_add", body_m, location=(0, 0, 0.7), scale=(1.1, 0.7, 0.28))
    part("primitive_cube_add", body_m, location=(-0.15, 0, 1.05), scale=(0.55, 0.5, 0.2))
    part("primitive_cube_add", neon, location=(0.0, 0.0, 0.58), scale=(1.12, 0.72, 0.035))
    part("primitive_cone_add", body_m, location=(0.9, 0, 0.9), rotation=(0, math.pi / 2, 0), vertices=4,
         radius1=0.3, depth=0.5)
    wheels = []
    for x in (-0.8, 0, 0.8):
        for y in (-0.95, 0.95):
            wh = bpy.data.objects.new("Wheel", None)
            bpy.context.collection.objects.link(wh)
            wh.parent, wh.location = rover, (x, y, 0.38)
            part("primitive_cylinder_add", dark, parent=wh, vertices=8, radius=0.3, depth=0.3,
                 rotation=(math.pi / 2, 0, 0))
            part("primitive_cube_add", neon, parent=wh, location=(0.0, 0.0, 0), scale=(0.1, 0.19, 0.4))
            wheels.append(wh)
    # drive in a straight line, wheels spinning
    for f, t in ((1, 0.0), (frames, 1.0)):
        key(rover, f, location=(-9 + t * 18, 0, 0.55))
        for wh in wheels:
            key(wh, f, rotation_euler=(0, t * 18 / 0.38, 0))
    # the camera rides alongside and turns around
    cam, tgt = camera((-5, -5, 2.5), (-9, 0, 1), 35)
    for f, t in ((1, 0.0), (frames, 1.0)):
        key(tgt, f, location=(-9 + t * 18, 0, 0.9))
        a = -2.2 + t * 1.3
        key(cam, f, location=(-9 + t * 18 + 7.5 * math.cos(a), 7.5 * math.sin(a), 2.2 + t))
    light("SUN", (0, 0, 10), 4.0, (1.0, 0.7, 0.55), rot=(math.radians(50), 0, math.radians(30)))
    save(sid)


if __name__ == "__main__":
    neon_fiber_crystal("neon-fiber-crystal")
    architectural_loft("architectural-loft")
    low_poly_cyber_rover("low-poly-cyber-rover")
