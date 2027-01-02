import { buildPluginHost } from './build-plugin-host.js'
import { build } from 'esbuild'
await Promise.all([
  build({
    entryPoints: ['web/main.js'],
    bundle: true,
    minify: true,
    outfile: 'dist/app.js',
    loader: { '.svg': 'dataurl' },
  }),
  buildPluginHost('dist'),
])
