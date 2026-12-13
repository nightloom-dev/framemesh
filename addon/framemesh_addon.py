bl_info = {
    "name": "FrameMesh",
    "author": "FrameMesh",
    "version": (0, 1, 0),
    "blender": (4, 5, 0),
    "location": "Properties > Render > FrameMesh",
    "description": "Render on FrameMesh (probe: registration only)",
    "category": "Render",
}

import bpy  # noqa: E402


class FRAMEMESH_OT_render(bpy.types.Operator):
    bl_idname = "framemesh.render"
    bl_label = "Render on FrameMesh"

    def execute(self, context):
        # stub: save .blend -> POST /api/jobs -> poll -> download (SPEC 8.5) comes later
        self.report({"INFO"}, "FrameMesh: not implemented yet")
        return {"FINISHED"}


class RENDER_PT_framemesh(bpy.types.Panel):
    bl_idname = "RENDER_PT_framemesh"
    bl_label = "FrameMesh"
    bl_space_type = "PROPERTIES"
    bl_region_type = "WINDOW"
    bl_context = "render"

    def draw(self, context):
        scene = context.scene
        self.layout.prop(scene, "framemesh_url")
        self.layout.prop(scene, "framemesh_price")
        self.layout.operator(FRAMEMESH_OT_render.bl_idname)


_classes = (FRAMEMESH_OT_render, RENDER_PT_framemesh)


def register():
    bpy.types.Scene.framemesh_url = bpy.props.StringProperty(
        name="Coordinator URL", default="http://localhost:3000")
    bpy.types.Scene.framemesh_price = bpy.props.IntProperty(
        name="Price per frame (shannon)", default=15000000, min=0)
    for c in _classes:
        bpy.utils.register_class(c)


def unregister():
    for c in reversed(_classes):
        bpy.utils.unregister_class(c)
    del bpy.types.Scene.framemesh_price
    del bpy.types.Scene.framemesh_url
