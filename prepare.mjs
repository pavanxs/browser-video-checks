import { createDecipheriv } from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

try {
  const root = path.join(process.env.RUNNER_TEMP, "browser-inputs")
  if (process.argv[2] === "clean") {
    fs.rmSync(root, { recursive: true, force: true })
  } else {
    const url = new URL(process.env.INPUT_URL)
    if (url.protocol !== "https:" || url.hostname !== "release-assets.githubusercontent.com") throw Error()
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(120000) })
    if (!res.ok) throw Error()
    const sealed = Buffer.from(await res.arrayBuffer())
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(process.env.INPUT_KEY, "base64"),
      sealed.subarray(0, 12),
    )
    decipher.setAuthTag(sealed.subarray(-16))
    const input = Buffer.concat([decipher.update(sealed.subarray(12, -16)), decipher.final()])
    delete process.env.INPUT_URL
    delete process.env.INPUT_KEY
    fs.mkdirSync(root, { mode: 0o700 })
    execFileSync("tar", ["-xzf", "-", "-C", root], { input, stdio: ["pipe", "ignore", "ignore"] })
    for (const name of ["dist/index.html", "feed-test.mp4", "res-test-1080.mp4", "points.json"]) {
      if (!fs.statSync(path.join(root, name)).isFile()) throw Error()
    }
  }
} catch {
  console.error("Private input preparation or cleanup failed. Check access expiry and package integrity.")
  process.exitCode = 1
}
