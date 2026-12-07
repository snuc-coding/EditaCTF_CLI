// Session changes must not report success when CTFd redirects but then refuses.
import assert from "node:assert/strict"
import { createCtfd } from "../lib/ctfd.ts"

type Reply = { status: number; body?: string; url?: string }
const ok = { status: 200, body: '{"success":true,"data":{"team_id":1}}' }

// Every form and /logout answers `form`; /users/me answers `me`.
function ctfd(me: Reply, form: Reply = { status: 302 }) {
  return createCtfd({
    fetch: async (url, init) => {
      const reply = url.endsWith("/api/v1/users/me")
        ? me
        : init?.method === "POST" || url.endsWith("/logout")
          ? form
          : { status: 200, body: "'csrfNonce': \"abc123\"" }
      const res = new Response(reply.body ?? null, { status: reply.status })
      Object.defineProperty(res, "url", { value: reply.url ?? url })
      return res
    },
  })
}

const banned = { status: 403, body: "<h2>You have been banned from this CTF</h2>" }

await ctfd(ok).login("a", "b")
await ctfd(ok).joinTeam("t", "p")
await ctfd(ok).logout()
await assert.rejects(ctfd(banned).login("a", "b"), { message: "You have been banned from this CTF" })
await assert.rejects(ctfd({ status: 200, body: "<html>", url: "/reset_password/x" }).login("a", "b"), /change your password/)
await assert.rejects(ctfd({ status: 403, body: '{"message":"no"}' }).login("a", "b"), /not allowed/)
for (const join of ["createTeam", "joinTeam"] as const) {
  await assert.rejects(ctfd({ status: 200, body: '{"success":true,"data":{"team_id":null}}' })[join]("t", "p"), /did not add you/)
}
await assert.rejects(ctfd(ok, banned).logout(), /did not log you out: You have been banned/)
console.log("ctfd session: ok")
