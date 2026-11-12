import {build} from 'esbuild';
import {schemeBlues} from 'd3-scale-chromatic';
import {readFile, readdir, writeFile} from 'node:fs/promises';

const result = await build({
    entryPoints: {
        leaderboard: 'leaderboard/frontend/src/leaderboard.tsx',
        wizard: 'leaderboard/frontend/src/wizard.tsx',
    },
    outdir: 'leaderboard/js',
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    define: {'process.env.NODE_ENV': '"production"'},
    target: 'es2020',
    minify: true,
    legalComments: 'inline',
    metafile: true,
});
const vendorCss = await readFile('node_modules/tom-select/dist/css/tom-select.default.min.css', 'utf8');
await writeFile('leaderboard/vendor.css', vendorCss.replace(/\/\*# sourceMappingURL=.*?\*\//g, ''));

const packages = [...new Set(Object.keys(result.metafile.inputs).map(file =>
    file.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1]).filter(Boolean))].sort();
const licenses = await Promise.all(packages.map(async name => {
    const directory = `node_modules/${name}`;
    const meta = JSON.parse(await readFile(`${directory}/package.json`, 'utf8'));
    const license = (await readdir(directory)).find(file => /^licen[cs]e(?:\..*)?$/i.test(file));
    // Sifter publishes its license notice in README.md instead of a LICENSE file.
    const notice = license ? await readFile(`${directory}/${license}`, 'utf8')
        : (await readFile(`${directory}/README.md`, 'utf8')).split('## License')[1];
    if (!notice) throw new Error(`No license notice for bundled package ${name}`);
    return `${name} ${meta.version}\n\n${notice}`;
}));
await writeFile('leaderboard/vendor-LICENSE.txt', licenses.join('\n\n--------------------\n\n'));

const sheet = await readFile('leaderboard/styles.css', 'utf8');
await writeFile('leaderboard/styles.css', sheet.replace(/--heat-([1-5]): [^;]+;/g,
    (_, level) => `--heat-${level}: ${schemeBlues[9][Number(level) - 1]};`));
