# usage: stub.py <init.ts> group,group,...   (rewrites in place)
import re, sys
p = sys.argv[1]; groups = set(sys.argv[2].split(',')) if len(sys.argv) > 2 and sys.argv[2] else set()
G = {
  'render':  ['createRenderPipeline', 'createRenderPass', 'createRenderBundleEncoder'],
  'compute': ['createComputePipeline', 'createGuardedComputePipeline', 'createComputePass'],
  'texture': ['createTexture'],
  'sampler': ['createSampler', 'createComparisonSampler'],
  'querySet':['createQuerySet'],
  'encoder': ['createCommandEncoder'],
}
s = open(p).read()
for g in groups:
  for m in G[g]:
    pos = 0
    while True:
      i = s.find(f'\n  {m}', pos)
      if i < 0: break
      pos = i + len(m) + 60
      # skip overload signatures ending with ';' on the same statement
      j = s.find('\n  }\n', i)
      if m == 'createGuardedComputePipeline':
        j = s.find('\n  }\n\n  pipe(', i)
      s = s[:i] + f'\n  {m}(..._a: any[]): any {{\n    throw new Error("stub");\n  STUBEND' + s[j+4:]
  if g == 'texture':
    s = s.replace('clearTextureUtilsCache(this.device);', '')
s = s.replace('STUBEND', '}\n')
open(p, 'w').write('// @ts-nocheck\n' + s)
