import { loadFlavors, typecheck } from './index.ts';
import { serve } from './protocol.ts';

serve('tsflavor', (configFileName, options) => {
  const flavors = loadFlavors(configFileName, options);
  return (source, fileName) => typecheck(source, fileName, flavors);
});
