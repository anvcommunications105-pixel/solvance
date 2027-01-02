import { build } from 'esbuild';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const AGENT_BUNDLE = path.join(root, 'connector/ai-agent.mjs');

/** The AI conversation as one plain JavaScript file, so that the office computer needs only Node.js. */
export async function bundleAgent(write: boolean): Promise<string> {
  const result = await build({
    entryPoints: [path.join(root, 'server/src/telephony/aiAgents/connectorEntry.ts')],
    absWorkingDir: root,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    charset: 'utf8',
    outfile: AGENT_BUNDLE,
    write,
    banner: { js: '// Made by `npm run build:connector`. Change the files in server/src/telephony/aiAgents instead.' },
  });
  return write ? '' : result.outputFiles![0].text;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await bundleAgent(true);
