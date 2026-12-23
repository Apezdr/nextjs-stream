// src/app/api/authenticated/admin/sidebar/route.ts
// GET: who is watching now and what waits for an admin, for the sidebar on
// every admin page. Admins only: it names viewers and what they watch.
import { NextResponse } from 'next/server'
import { adminGate } from '@src/lib/roles/gates'
import { getSidebarData } from '@src/lib/adminSidebar'

export async function GET() {
  const admin = await adminGate.route()
  if (admin instanceof Response) return admin
  return NextResponse.json(await getSidebarData())
}
