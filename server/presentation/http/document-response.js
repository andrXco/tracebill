import path from "node:path"

export function sendStoredDocument(
  response,
  fileStorage,
  record,
  missingMessage,
) {
  if (!record?.storedFileName) {
    return response.status(404).json({ error: missingMessage })
  }

  const filePath = fileStorage.pathFor(record.storedFileName)
  const extension = path.extname(filePath).toLowerCase()
  const fileName = path
    .basename(record.originalFileName || filePath)
    .replace(/["\\\r\n]/g, "_")
  response.type(extension === ".pdf" ? "application/pdf" : "application/xml")
  response.set("Content-Disposition", `inline; filename="${fileName}"`)
  return response.sendFile(filePath)
}
