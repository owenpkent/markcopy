// What the export expression does when Blender runs it.
//
// The expression is Python, and the part worth testing is the part that decides
// which options a given exporter is handed: an option it lacks, or an enum value
// it does not list, has to be dropped, because Blender rejects the whole call
// for one bad argument. That cannot be checked by reading the string. So it is
// run, in a real Python, against a stand-in `bpy` that describes an exporter
// and records what it is called with.
//
// No Blender is started. Where there is no Python either the cases are skipped;
// CI has one.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { EXPORT_EXPR } from '../src/blendExport';

/** A Python that actually runs. On Windows `python` can be a stub that does not. */
const python = ['python3', 'python'].find((name) => {
  try {
    const probe = spawnSync(name, ['-c', 'print(40+2)'], { encoding: 'utf8', timeout: 20_000 });
    return probe.status === 0 && probe.stdout.trim() === '42';
  } catch {
    return false;
  }
});

/** One property of the stand-in exporter: its type and, for an enum, the values it lists. */
type Prop = { type: 'BOOLEAN' } | { type: 'ENUM'; items: string[] };

// Builds the smallest `bpy` the expression touches, runs the expression exactly
// as Blender would be handed it, and prints the keyword arguments the exporter
// was called with.
const HARNESS = `
import json, sys, types

spec = json.loads(sys.argv[1])

class Item:
    def __init__(self, identifier):
        self.identifier = identifier

class Prop:
    def __init__(self, d):
        self.type = d['type']
        self.enum_items = [Item(i) for i in d.get('items', [])]

class Props(dict):
    pass

class Gltf:
    def get_rna_type(self):
        t = types.SimpleNamespace()
        t.properties = Props({n: Prop(d) for n, d in spec.items()})
        return t
    def __call__(self, **kwargs):
        print('CALLED ' + json.dumps(kwargs, sort_keys=True))

bpy = types.ModuleType('bpy')
bpy.ops = types.SimpleNamespace(export_scene=types.SimpleNamespace(gltf=Gltf()))
sys.modules['bpy'] = bpy
expression = sys.stdin.read()
sys.argv = ['blender', '--', 'OUT.glb']
# One namespace for globals and locals, as Blender gives --python-expr.
exec(expression, {'__name__': '__main__'})
`;

/** What an exporter with these properties is called with. */
function calledWith(spec: Record<string, Prop>): Record<string, unknown> {
  const run = spawnSync(python as string, ['-c', HARNESS, JSON.stringify(spec)], {
    input: EXPORT_EXPR,
    encoding: 'utf8',
    timeout: 20_000,
  });
  const line = run.stdout.split(/\r?\n/).find((l) => l.startsWith('CALLED '));
  if (run.status !== 0 || line === undefined) {
    throw new Error(`the expression failed: ${run.stderr || run.stdout}`);
  }
  return JSON.parse(line.slice('CALLED '.length)) as Record<string, unknown>;
}

const BOOL: Prop = { type: 'BOOLEAN' };
/** The exporter of a current Blender, as far as the expression's options go. */
const CURRENT: Record<string, Prop> = {
  // Worked out when the dialog opens, so it lists nothing ahead of time.
  export_format: { type: 'ENUM', items: [] },
  export_image_format: { type: 'ENUM', items: ['AUTO', 'JPEG', 'WEBP', 'NONE'] },
  export_apply: BOOL,
  use_visible: BOOL,
  use_active_scene: BOOL,
  export_current_frame: BOOL,
  export_animations: BOOL,
  export_skins: BOOL,
  export_morph: BOOL,
  export_cameras: BOOL,
  export_lights: BOOL,
  export_draco_mesh_compression_enable: BOOL,
};

describe.runIf(python !== undefined)('the export expression, run', () => {
  it('hands a current exporter every option, and the output path from after the --', () => {
    expect(calledWith(CURRENT)).toEqual({
      filepath: 'OUT.glb',
      export_format: 'GLB',
      export_image_format: 'NONE',
      export_apply: true,
      use_visible: true,
      use_active_scene: true,
      export_current_frame: true,
      export_animations: false,
      export_skins: false,
      export_morph: false,
      export_cameras: false,
      export_lights: false,
      export_draco_mesh_compression_enable: false,
    });
  });

  // Blender 3.0: the option is there, and NONE is not one of its values.
  it('drops an enum value the exporter does not list, and keeps the option out altogether', () => {
    const called = calledWith({
      ...CURRENT,
      export_image_format: { type: 'ENUM', items: ['AUTO', 'JPEG'] },
    });
    expect(called).not.toHaveProperty('export_image_format');
    // Nothing else is lost with it.
    expect(called).toMatchObject({ export_format: 'GLB', export_apply: true, use_visible: true });
  });

  it('drops an option the exporter does not have', () => {
    const { use_active_scene: _scene, export_current_frame: _frame, ...older } = CURRENT;
    const called = calledWith(older);
    expect(called).not.toHaveProperty('use_active_scene');
    expect(called).not.toHaveProperty('export_current_frame');
    expect(called).toMatchObject({ filepath: 'OUT.glb', export_format: 'GLB' });
  });

  it('passes a value to an enum that lists nothing ahead of time', () => {
    expect(calledWith(CURRENT)).toMatchObject({ export_format: 'GLB' });
    // And refuses the same value once the enum does list its values without it.
    const called = calledWith({ ...CURRENT, export_format: { type: 'ENUM', items: ['GLTF'] } });
    expect(called).not.toHaveProperty('export_format');
  });
});
