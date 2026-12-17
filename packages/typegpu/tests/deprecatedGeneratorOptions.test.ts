import { describe, expect } from 'vitest';
import { d, tgpu } from 'typegpu';
import { type FunctionDefinitionOptions, WgslGenerator } from 'typegpu/~internal';
import { it } from 'typegpu-testing-utility';

/**
 * Records the name of every function it generates
 */
class RecordingGenerator extends WgslGenerator {
  declare languageKey: 'wgsl';
  static readonly generated: (string | undefined)[] = [];

  functionDefinition(options: FunctionDefinitionOptions): string {
    RecordingGenerator.generated.push(options.name);
    return super.functionDefinition(options);
  }
}

describe('deprecated shader generator options', () => {
  it('uses `unstable_shaderGenerator` passed to tgpu.resolve', () => {
    RecordingGenerator.generated.length = 0;
    const add = tgpu.fn([d.f32, d.f32], d.f32)((a, b) => a + b);

    const code = tgpu.resolve([add], {
      unstable_shaderGenerator: new RecordingGenerator(),
    });

    expect(RecordingGenerator.generated).toStrictEqual(['add']);
    expect(code).toBe(tgpu.resolve([add]));
  });

  it('uses `unstable_shaderGeneratorClass` passed to tgpu.initFromDevice for pipelines', ({
    device,
  }) => {
    RecordingGenerator.generated.length = 0;
    const root = tgpu.initFromDevice({
      device,
      unstable_shaderGeneratorClass: RecordingGenerator,
    });
    expect(root['~unstable'].shaderGeneratorClass).toBe(RecordingGenerator);

    const main = tgpu.computeFn({ workgroupSize: [1] })(() => {});
    root.unwrap(root.createComputePipeline({ compute: main }));

    expect(RecordingGenerator.generated).toStrictEqual(['main']);
  });
});
