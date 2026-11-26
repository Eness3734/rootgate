import pkg from '../../../package.json';

export const dynamic = 'force-dynamic';

/** Served on every host. The demo runner checks runId to make sure it talks to the server it started. */
export async function GET() {
  return Response.json({
    name: 'rootgate-demo-sites',
    version: pkg.version,
    pid: process.pid,
    runId: process.env.ROOTGATE_RUN_ID ?? null,
  });
}
