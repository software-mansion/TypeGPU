import { defineBuildConfig } from '@typegpu/tgpu-dev-cli/build';
import typegpu from 'unplugin-typegpu/babel';

export default defineBuildConfig({
  plugins: [typegpu],
});
