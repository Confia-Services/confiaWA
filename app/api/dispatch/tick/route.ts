// One dispatch step for every open request, then the due reminders. Called every minute by Supabase (pg_cron → pg_net, migration 0022)
// with `Authorization: Bearer $DISPATCH_SECRET`; a Vercel cron or a manual curl work the same way.

import { NextRequest } from 'next/server'
import { timingSafeEqual } from 'crypto'
import { env } from '@/lib/env'
import { dispatcher } from '@/lib/despacho'
import { reminders } from '@/lib/recordatorios'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

function authorized(req: NextRequest): boolean {
  const secret = env.dispatchSecret()
  if (!secret) return false
  const header = req.headers.get('authorization') ?? ''
  const given = header.replace(/^Bearer\s+/i, '')
  const a = Buffer.from(given), b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function run(req: NextRequest): Promise<Response> {
  if (!env.dispatchSecret()) return Response.json({ error: 'DISPATCH_SECRET is not set' }, { status: 503 })
  if (!authorized(req)) return new Response('Unauthorized', { status: 401 })
  try {
    const summary = await dispatcher().tick()
    // Reminders ride the same minute (hito 7); a failure there must not hide a dispatch failure or vice versa.
    const rem = await reminders().tick().catch((err) => { console.error('[recordatorios/tick]', err); return null })
    return Response.json({ ok: true, ...summary, reminders: rem })
  } catch (err) {
    console.error('[dispatch/tick]', err)
    return Response.json({ ok: false }, { status: 500 })
  }
}

export const POST = run
export const GET = run
