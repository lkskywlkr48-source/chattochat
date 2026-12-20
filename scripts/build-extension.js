// Build the IDE extension into dist/chattochat-<version>.vsix (no dependencies).
// The extension carries its own copy of the CLI in lib/, so it works offline.
// Needs the `zip` command (macOS and most Linux systems have it).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'package.json'), 'utf8'));
const cli = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (ext.version !== cli.version) throw new Error(`version mismatch: extension ${ext.version}, cli ${cli.version}`);

const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'vsix');
const OUT = path.join(DIST, `chattochat-${ext.version}.vsix`);
fs.rmSync(STAGE, { recursive: true, force: true });
fs.rmSync(OUT, { force: true });

const copy = (from, to) => fs.cpSync(path.join(ROOT, from), path.join(STAGE, 'extension', to), { recursive: true });
copy('extension', '.');
copy('src', 'lib/src');
copy('bin', 'lib/bin');
copy('templates', 'lib/templates');
copy('package.json', 'lib/package.json');
copy('LICENSE', 'LICENSE.txt');
copy('README.md', 'README.md');

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const nls = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'package.nls.json'), 'utf8'));
fs.writeFileSync(path.join(STAGE, 'extension.vsixmanifest'), `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${esc(ext.name)}" Version="${esc(ext.version)}" Publisher="${esc(ext.publisher)}" />
    <DisplayName>${esc(ext.displayName)}</DisplayName>
    <Description xml:space="preserve">${esc(nls.description)}</Description>
    <Tags>${esc(ext.keywords.join(','))}</Tags>
    <Categories>${esc(ext.categories.join(','))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${esc(ext.engines.vscode)}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${esc(ext.extensionKind.join(','))}" />
      <Property Id="Microsoft.VisualStudio.Services.Links.Source" Value="${esc(ext.repository.url)}" />
    </Properties>
    <License>extension/LICENSE.txt</License>
  </Metadata>
  <Installation><InstallationTarget Id="Microsoft.VisualStudio.Code" /></Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true" />
  </Assets>
</PackageManifest>
`);

const types = { '.json': 'application/json', '.js': 'application/javascript', '.md': 'text/markdown', '.html': 'text/html',
  '.svg': 'image/svg+xml', '.txt': 'text/plain', '.vsixmanifest': 'text/xml' };
const seen = new Set();
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else {
      const x = path.extname(e.name).toLowerCase();
      if (!types[x]) throw new Error(`no content type for ${p}`);
      seen.add(x);
    }
  }
})(STAGE);
fs.writeFileSync(path.join(STAGE, '[Content_Types].xml'), `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${[...seen].map((x) => `<Default Extension="${x}" ContentType="${types[x]}" />`).join('')}</Types>
`);

execFileSync('zip', ['-q', '-r', '-X', OUT, '[Content_Types].xml', 'extension.vsixmanifest', 'extension'], { cwd: STAGE, stdio: 'inherit' });
fs.rmSync(STAGE, { recursive: true, force: true });
console.log(path.relative(process.cwd(), OUT));
