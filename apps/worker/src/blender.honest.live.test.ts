import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REF_SPP, REF_WIDTH, TILE_SIZE, hexToBytes, sha256, verifyFrame } from '@framemesh/protocol';
import type { Hex } from '@framemesh/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderFile } from './blender.ts';
import type { RenderBorder, RunState } from './blender.ts';
import { sealFrame } from './rogue.ts';

// Live check with a real Blender: skipped unless BLENDER_BIN is set (CI has none).
const bin = process.env.BLENDER_BIN;

const FRAME = 192; // the reference is REF_WIDTH wide, so pixel-size effects differ between the three renders
const SPP = 8;
const XY = TILE_SIZE;
// Tile border, same arithmetic as `tileBorder` (docs/modules/scenes.md).
const border: RenderBorder = {
  min_x: (XY + 0.5) / FRAME, max_x: (XY + TILE_SIZE + 0.5) / FRAME, min_y: (FRAME - XY - TILE_SIZE + 0.5) / FRAME, max_y: (FRAME - XY + 0.5) / FRAME,
};

const SHIFT = "s.use_nodes=True;t=s.node_tree;t.nodes.clear();a=t.nodes.new('CompositorNodeRLayers');b=t.nodes.new('CompositorNodeTranslate');b.inputs[1].default_value=30;b.inputs[2].default_value=20;o=t.nodes.new('CompositorNodeComposite');t.links.new(a.outputs[0],b.inputs[0]);t.links.new(b.outputs[0],o.inputs[0])";
const TEXT_STRIP = "s.sequence_editor_create();q=s.sequence_editor.strips.new_effect(name='t',type='TEXT',channel=1,frame_start=1,frame_end=10);q.text='HELLO';q.font_size=60";
// Stamp key moved to an NLA strip (the "Push Down" button), optionally wrapped into a meta strip.
const PUSH = "r.use_stamp=True;s.keyframe_insert(data_path='render.use_stamp',frame=1);ad=s.animation_data;t=ad.nla_tracks.new();t.strips.new('n',1,ad.action);ad.action=None";
const META = PUSH + ";ar=bpy.context.screen.areas[0];ar.type='NLA_EDITOR';t.select=True;[setattr(u,'select',True) for u in t.strips];rg=[x for x in ar.regions if x.type=='WINDOW'][0];exec('with bpy.context.temp_override(area=ar,region=rg):\\n bpy.ops.nla.meta_add()');assert t.strips[0].type=='META'";
// One action with two slots: the stamp curve lives in the second one, which the legacy `action.fcurves` does not list.
const TWO_SLOTS = "a=bpy.data.actions.new('a');o=a.slots.new('OBJECT','o');q=a.slots.new('SCENE','s');st=a.layers.new('L').strips.new(type='KEYFRAME');st.channelbag(o,ensure=True).fcurves.new('location',index=0).keyframe_points.insert(1,1.0);st.channelbag(q,ensure=True).fcurves.new('render.use_stamp').keyframe_points.insert(1,1.0);d=s.animation_data_create();d.action=a;d.action_slot=q";
// A scene F-curve with an arbitrary data path (valid paths only through the layered-action API), assigned to the scene.
const CURVE = (path: string, value: number): string =>
  `a=bpy.data.actions.new('a');q=a.slots.new('SCENE','s');a.layers.new('L').strips.new(type='KEYFRAME').channelbag(q,ensure=True).fcurves.new('${path}').keyframe_points.insert(1,${value});d=s.animation_data_create();d.action=a;d.action_slot=q`;
const KEY = (path: string, value: string): string => `${value};s.keyframe_insert(data_path='${path}',frame=1)`;

// A driver on another datablock whose variable reads a scene property (ykp.21). `bg` is the World's Background node.
const BG = "w=s.world;w.use_nodes=True;bg=w.node_tree.nodes['Background']";
const DRV = (target: string, expr: string, vtype: string, extra: string): string =>
  `${BG};dr=${target}.driver_add('default_value').driver;dr.type='SCRIPTED';v=dr.variables.new();v.name='b';v.type='${vtype}';${extra};dr.expression='${expr}'`;
const SCENE_VAR = (path: string): string => `v.targets[0].id_type='SCENE';v.targets[0].id=s;v.targets[0].data_path='${path}'`;
const WORLD_STRENGTH = "bg.inputs[1]";
const MATERIAL_RED = "mt.node_tree.nodes['Principled BSDF'].inputs[0]";
const MATERIAL = "mt=bpy.data.materials['Material'];mt.use_nodes=True";

// Every case is a scene setting that, left alone, makes an honest frame differ from the control; the frame, the reference and the
// tile must be byte-identical to the control scene's (PNG metadata is already stripped by renderFile).
const CASES: [string, string][] = [
  ['metadata stamp on', 'r.use_stamp=True'],
  ['a tiny Cycles time limit', 's.cycles.time_limit=0.001'],
  ['stamp and time limit', 'r.use_stamp=True;s.cycles.time_limit=0.001'],
  ['a compositor node with an offset in pixels', SHIFT],
  ['a text strip in the sequencer', TEXT_STRIP + ';r.use_sequencer=True'],
  ['a keyframe on use_stamp', KEY('render.use_stamp', 'r.use_stamp=True')],
  ['a driver on use_stamp', "r.use_stamp=False;d=s.driver_add('render.use_stamp').driver;d.type='SCRIPTED';d.expression='1'"],
  ['a keyframe on cycles.time_limit', KEY('cycles.time_limit', 's.cycles.time_limit=0.001')],
  ['a keyframe on cycles.samples', KEY('cycles.samples', 's.cycles.samples=1')],
  ['a keyframe on cycles.seed', KEY('cycles.seed', 's.cycles.seed=99')],
  ['the stamp key in an NLA strip', PUSH],
  ['the stamp key in a meta strip of the NLA', META],
  ['the stamp key in the second slot of an action', TWO_SLOTS],
  ['a keyframe on cycles["seed"] (bracket path)', `s.cycles.seed=99;s.keyframe_insert(data_path='["cycles"]["seed"]',frame=1)`],
  ['a curve through the back-reference path to the scene settings', CURVE('view_layers["ViewLayer"].depsgraph.scene.render.use_stamp', 1)],
  ['a curve on the raw id-property path ["cycles"]["seed"]', "s.cycles.seed=7;" + CURVE('["cycles"]["seed"]', 99)],
  // not a setting the expression forces: True at frame 1, False at frame 5, saved at frame 5 (stored value False); played back it would be True
  ['a keyframe on render.film_transparent, played back', "r.film_transparent=True;s.keyframe_insert(data_path='render.film_transparent',frame=1);r.film_transparent=False;s.keyframe_insert(data_path='render.film_transparent',frame=5);s.frame_set(5)"],
  ['a colour-management driver that reads render.use_border', "dr=s.view_settings.driver_add('exposure').driver;dr.type='SCRIPTED';v=dr.variables.new();v.name='b';v.type='SINGLE_PROP';v.targets[0].id_type='SCENE';v.targets[0].id=s;v.targets[0].data_path='render.use_border';dr.expression='4*b'"],
  ['a world driver that reads render.use_border', DRV('bg.inputs[1]', '1+3*b', 'SINGLE_PROP', SCENE_VAR('render.use_border'))],
  ['a world driver that reads the scene through a pointer property of an object', DRV('bg.inputs[1]', '1+3*b', 'SINGLE_PROP', "e=bpy.data.objects.new('e',None);s.collection.objects.link(e);e['sc']=s;v.targets[0].id_type='OBJECT';v.targets[0].id=e;v.targets[0].data_path='[\"sc\"].render.use_border'")],
  ['a world driver that reads render.use_border through the active scene (context property)', DRV('bg.inputs[1]', '1+3*b', 'CONTEXT_PROP', "v.targets[0].context_property='ACTIVE_SCENE';v.targets[0].data_path='render.use_border'")],
  ['freestyle on', 'r.use_freestyle=True'],
  ['multiview on', "r.use_multiview=True;r.views_format='STEREO_3D'"],
  ['layer samples in use', "s.cycles.use_layer_samples='USE';s.view_layers[0].samples=1"],
];

describe.skipIf(!bin)('real Blender: uploaded scene settings that must not break an honest frame', () => {
  let dir = '';
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'fm-live-honest-')); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let n = 0;

  /** Saves a scene from the factory startup file with `set` applied, then renders frame, reference and tile of it. */
  async function renders(set: string, expr?: (e: string) => string) {
    const blend = join(dir, `scene${n++}.blend`);
    const py = `import bpy;s=bpy.context.scene;r=s.render;s.render.engine='CYCLES';${set};bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blend)})`;
    expect(spawnSync(bin!, ['-b', '--factory-startup', '--python-expr', py], { stdio: 'ignore', timeout: 60_000 }).status).toBe(0);
    const sig = new AbortController().signal;
    const spawn = expr && ((cmd: string, args: string[], o: object) => {
      const a = [...args];
      a[a.indexOf('--python-expr') + 1] = expr(a[a.indexOf('--python-expr') + 1]!);
      return nodeSpawn(cmd, a, o);
    });
    const go = (o: { spp: number; res: { width: number; height: number }; denoise?: boolean; border?: RenderBorder }) => {
      const d = join(dir, `r${n++}`);
      mkdirSync(d);
      const state: RunState = { exited: null, wasKilled: () => false };
      return renderFile({ bin: bin!, timeoutMs: 60_000, spawn }, { scenePath: blend, dir: d, k: 0, seed: 7, ...o }, sig, state);
    };
    const frame = await go({ spp: SPP, res: { width: FRAME, height: FRAME } });
    const ref = await go({ spp: REF_SPP, res: { width: REF_WIDTH, height: REF_WIDTH }, denoise: true });
    const tile = await go({ spp: SPP, res: { width: FRAME, height: FRAME }, border });
    return { frame, ref, tile };
  }
  const bytes = (a: Uint8Array): string => Buffer.from(a).toString('base64');

  let control: Awaited<ReturnType<typeof renders>>;
  beforeAll(async () => { control = await renders('pass'); }, 120_000); // runs after the directory is made

  it('the control scene passes the reference check and the tile check', async () => {
    const PRE = `0x${'11'.repeat(32)}` as Hex;
    const NONCE = `0x${'22'.repeat(12)}` as Hex;
    const { ct } = await sealFrame({ png: control.frame, wrongKey: false }, 'live:0:node', PRE, NONCE);
    const v = await verifyFrame({ ct, nonce: NONCE, aad: 'live:0:node', preimage: PRE, payment_hash: await sha256(hexToBytes(PRE)), ref_png: control.ref, tile_png: control.tile, x: XY, y: XY });
    console.log(`LIVE HONEST control: ${v.verdict} ssim=${v.ssim?.toFixed(4)} tile=${v.tile_score?.toFixed(4)}`);
    expect(v.verdict).toBe('PASS');
  }, 60_000);

  it.each(CASES)('%s: frame, reference and tile are byte-identical to the control', async (_name, set) => {
    const r = await renders(set);
    expect(bytes(r.frame) === bytes(control.frame)).toBe(true);
    expect(bytes(r.ref) === bytes(control.ref)).toBe(true);
    expect(bytes(r.tile) === bytes(control.tile)).toBe(true);
  }, 180_000);

  it('colour-management animation survives: a keyframed exposure next to a stamp key renders like a plain scene with that exposure', async () => {
    // Exposure 1 at frame 1, -2 at frame 5, scene left at frame 5: the file loads with -2 and renders frame 1. Only a kept F-curve
    // gives the frame of exposure 1; with every curve removed the frame has exposure -2.
    const e = (v: number, f: number): string => `s.view_settings.exposure=${v};s.keyframe_insert(data_path='view_settings.exposure',frame=${f})`;
    const keyed = await renders(`${e(1, 1)};${e(-2, 5)};r.use_stamp=True;s.keyframe_insert(data_path='render.use_stamp',frame=1);s.frame_set(5)`);
    const plain = await renders('s.view_settings.exposure=1.0');
    expect(bytes(keyed.frame) === bytes(plain.frame)).toBe(true);
    expect(bytes(keyed.frame) === bytes(control.frame)).toBe(false);
  }, 180_000);

  it('a driver on a material node tree that reads render.resolution_x is removed: the frame renders like the saved value', async () => {
    const c = `${MATERIAL_RED}.driver_add('default_value',0).driver`;
    const driven = await renders(`${MATERIAL};dr=${c};dr.type='SCRIPTED';v=dr.variables.new();v.name='b';v.type='SINGLE_PROP';${SCENE_VAR('render.resolution_x')};dr.expression='0.8-0.5*(b>1000)'`);
    const plain = await renders(`${MATERIAL};${MATERIAL_RED}.default_value[0]=0.3`);
    expect(bytes(driven.frame) === bytes(plain.frame)).toBe(true);
    expect(bytes(driven.frame) === bytes(control.frame)).toBe(false);
  }, 180_000);

  // Saved at frame 5, so the stored strength (6) differs from the one the driver gives at the rendered frame 1 (2).
  it('a world driver that reads frame_current stays and still animates', async () => {
    const driven = await renders(`${DRV(WORLD_STRENGTH, '1+b', 'SINGLE_PROP', SCENE_VAR('frame_current'))};s.frame_set(5)`);
    const plain = await renders(`${BG};${WORLD_STRENGTH}.default_value=2.0`); // frame 1 + k 0: b = 1
    expect(bytes(driven.frame) === bytes(plain.frame)).toBe(true);
    expect(bytes(driven.frame) === bytes(control.frame)).toBe(false);
  }, 180_000);

  it('a world driver that reads frame_start (a property directly on the scene) is removed: the frame renders the saved strength', async () => {
    const driven = await renders(`${DRV(WORLD_STRENGTH, 'b+frame', 'SINGLE_PROP', SCENE_VAR('frame_start'))};s.frame_set(5)`);
    const plain = await renders(`${BG};${WORLD_STRENGTH}.default_value=6.0`); // saved at frame 5: 1 + 5
    expect(bytes(driven.frame) === bytes(plain.frame)).toBe(true);
  }, 180_000);

  // Saved at frame 5 (stored x = 6); only a kept driver gives x = 2 at the rendered frame 1. SINGLE_PROP `location[0]` resolves to a
  // plain float (no owner), so it also pins down that a path whose owner cannot be read is left alone.
  it.each([
    ['TRANSFORMS', "v.type='TRANSFORMS';v.targets[0].id=e;v.targets[0].transform_type='LOC_X'"],
    ['SINGLE_PROP location[0]', "v.type='SINGLE_PROP';v.targets[0].id=e;v.targets[0].data_path='location[0]'"],
  ])('an object driver that reads another object (a rig, %s) stays', async (_name, variable) => {
    const rig = `o=bpy.data.objects['Cube'];e=bpy.data.objects.new('e',None);s.collection.objects.link(e);e.location.x=2;dr=o.driver_add('location',0).driver;dr.type='SCRIPTED';v=dr.variables.new();v.name='b';${variable};dr.expression='b+frame-1';s.frame_set(5)`;
    const driven = await renders(rig);
    const plain = await renders("bpy.data.objects['Cube'].location.x=2");
    expect(bytes(driven.frame) === bytes(plain.frame)).toBe(true);
    expect(bytes(driven.frame) === bytes(control.frame)).toBe(false);
  }, 180_000);

  it('a broken expression fails the render (--python-exit-code)', async () => {
    await expect(renders('pass', (e) => `${e};raise RuntimeError('broken')`)).rejects.toThrow('blender exited with code 1');
  }, 60_000);
});
