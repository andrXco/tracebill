import { Router } from "express"
import { sendStoredDocument } from "../document-response.js"

export function createInvoiceRouter({
  invoiceService,
  fileStorage,
  uploadFile,
}) {
  const router = Router()

  router.post("/extract", uploadFile, async (request, response) => {
    response.json(await invoiceService.extract(request.file))
  })

  router.post("/", async (request, response) => {
    response.status(201).json(await invoiceService.create(request.body))
  })

  router.get("/", (_request, response) => response.json(invoiceService.list()))

  router.patch("/:id", async (request, response) => {
    const invoice = await invoiceService.update(
      request.params.id,
      request.body || {},
    )
    response
      .status(invoice ? 200 : 404)
      .json(invoice || { error: "No encontramos esta factura." })
  })

  router.get("/:id/file", async (request, response) => {
    const invoice = invoiceService.getById(request.params.id)
    return sendStoredDocument(
      response,
      fileStorage,
      invoice,
      "Esta factura no tiene el archivo original guardado.",
    )
  })

  return router
}
