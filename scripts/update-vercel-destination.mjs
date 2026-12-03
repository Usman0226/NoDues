import fs from 'node:fs';
import path from 'node:path';

const targetDestination = process.argv[2];
if (!targetDestination) {
  console.error('Usage: node scripts/update-vercel-destination.mjs <destination-url>');
  process.exit(1);
}

const vercelConfigPath = path.resolve(process.cwd(), 'client/vercel.json');
const raw = fs.readFileSync(vercelConfigPath, 'utf8');
const config = JSON.parse(raw);

if (!Array.isArray(config.rewrites)) {
  throw new Error('Invalid client/vercel.json: missing rewrites array');
}

const apiRewrite = config.rewrites.find((r) => r.source === '/api/:path*');
if (!apiRewrite) {
  config.rewrites.unshift({
    source: '/api/:path*',
    destination: targetDestination,
  });
} else {
  if (apiRewrite.destination === targetDestination) {
    console.log(`client/vercel.json already points to ${targetDestination}`);
    process.exit(0);
  }
  apiRewrite.destination = targetDestination;
}

fs.writeFileSync(vercelConfigPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
console.log(`Updated client/vercel.json -> ${targetDestination}`);
