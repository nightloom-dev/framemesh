# blender -b --factory-startup --python addon/test_register.py
import importlib.util
import os
import sys

import bpy


def main():
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "framemesh_addon.py")
    spec = importlib.util.spec_from_file_location("framemesh_addon", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.register()
    assert hasattr(bpy.types, "RENDER_PT_framemesh"), "panel not registered"
    assert bpy.types.RENDER_PT_framemesh.bl_context == "render"
    assert hasattr(bpy.ops.framemesh, "render"), "operator not registered"
    scene = bpy.context.scene
    assert scene.framemesh_price == 15000000
    assert scene.framemesh_url
    assert bpy.ops.framemesh.render() == {"FINISHED"}
    mod.unregister()
    assert not hasattr(bpy.types, "RENDER_PT_framemesh"), "panel left after unregister"
    assert not hasattr(bpy.types.Scene, "framemesh_url")
    print("OK")


try:
    main()
except BaseException as e:  # Blender -b exits 0 on script errors otherwise
    print("FAIL:", repr(e))
    sys.exit(1)
