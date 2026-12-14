const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const pngToIco = require('png-to-ico');

const root = path.resolve(__dirname, '..');
const makeAndroid = process.argv.includes('--android');
const artwork = fs.readFileSync(path.join(root, 'icon.svg'));
const foreground = fs.readFileSync(path.join(root, 'icon-foreground.svg'));
const buildDir = path.join(root, 'build');

async function main() {
  fs.mkdirSync(buildDir, { recursive: true });
  const pngPath = path.join(buildDir, 'orbita-bbq-icon.png');
  await sharp(artwork).resize(1024, 1024).png().toFile(pngPath);
  const icoPaths = [];
  for (const size of [16, 24, 32, 48, 64, 128, 256]) {
    const iconPng = path.join(buildDir, 'orbita-bbq-icon-' + size + '.png');
    await sharp(artwork).resize(size, size).png().toFile(iconPng);
    icoPaths.push(iconPng);
  }
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), await pngToIco(icoPaths));

  if (!makeAndroid) {
    console.log('Windows icon generated.');
    return;
  }

  const res = path.join(root, 'android', 'app', 'src', 'main', 'res');
  if (!fs.existsSync(res)) throw new Error('Android resources directory not found.');
  const densities = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

  for (const [density, factor] of Object.entries(densities)) {
    const folder = path.join(res, 'mipmap-' + density);
    fs.mkdirSync(folder, { recursive: true });
    const iconSize = Math.round(48 * factor);
    const foregroundSize = Math.round(108 * factor);
    const iconPng = await sharp(artwork).resize(iconSize, iconSize).png().toBuffer();
    const foregroundPng = await sharp(foreground)
      .resize(foregroundSize, foregroundSize, { fit: 'contain' }).png().toBuffer();

    fs.writeFileSync(path.join(folder, 'ic_launcher.png'), iconPng);
    fs.writeFileSync(path.join(folder, 'ic_launcher_round.png'), iconPng);
    fs.writeFileSync(path.join(folder, 'ic_launcher_foreground.png'), foregroundPng);
  }

  const adaptiveDir = path.join(res, 'mipmap-anydpi-v26');
  fs.mkdirSync(adaptiveDir, { recursive: true });
  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`;
  for (const file of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    fs.writeFileSync(path.join(adaptiveDir, file), adaptiveXml);
  }

  const valuesDir = path.join(res, 'values');
  fs.mkdirSync(valuesDir, { recursive: true });
  const backgroundPath = path.join(valuesDir, 'ic_launcher_background.xml');
  let backgroundXml = fs.existsSync(backgroundPath)
    ? fs.readFileSync(backgroundPath, 'utf8')
    : '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n</resources>\n';
  if (backgroundXml.includes('name="ic_launcher_background"')) {
    backgroundXml = backgroundXml.replace(
      /(<color name="ic_launcher_background">)[^<]*(<\/color>)/,
      '$1#172b3a$2'
    );
  } else {
    backgroundXml = backgroundXml.replace('</resources>',
      '    <color name="ic_launcher_background">#172b3a</color>\n</resources>');
  }
  fs.writeFileSync(backgroundPath, backgroundXml);
  console.log('Android launcher icons generated.');
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
