import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"

export function createFileStorage({
  uploadDir,
  fileSystem = fs,
  createId = randomUUID,
}) {
  return {
    async store(file) {
      const sourceRef = createId()
      const extension = path.extname(file.originalname).toLowerCase()
      const storedFileName = `${sourceRef}${extension}`
      await fileSystem.writeFile(
        path.join(uploadDir, storedFileName),
        file.buffer,
        { flag: "wx" },
      )
      return { sourceRef, storedFileName }
    },

    async findExtracted(sourceRef) {
      for (const extension of [".xml", ".pdf"]) {
        const storedFileName = `${sourceRef}${extension}`
        try {
          await fileSystem.access(path.join(uploadDir, storedFileName))
          return storedFileName
        } catch {
          // Try the next supported document type.
        }
      }
      return null
    },

    pathFor(storedFileName) {
      return path.join(uploadDir, path.basename(storedFileName))
    },
  }
}
