import path from "node:path"
import { fileURLToPath } from "node:url"
import { createApp } from "./app.js"
import { createDependencies } from "./container.js"

const dependencies = createDependencies()
export const app = createApp(dependencies)

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const port = Number(process.env.API_PORT || 3001)
  app.listen(port, "127.0.0.1", () => {
    dependencies.startBackgroundTasks()
    console.log(`TraceBill API disponible en http://localhost:${port}`)
  })
}
