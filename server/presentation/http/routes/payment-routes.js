import { Router } from "express"
import { sendStoredDocument } from "../document-response.js"

export function createPaymentRouter({
  paymentService,
  fileStorage,
  uploadFile,
}) {
  const router = Router()

  router.post("/extract", uploadFile, async (request, response) => {
    response.json(await paymentService.extract(request.file))
  })

  router.post("/", async (request, response) => {
    response.status(201).json(await paymentService.create(request.body))
  })

  router.get("/", (_request, response) => response.json(paymentService.list()))

  router.patch("/:id", async (request, response) => {
    response.json(
      await paymentService.update(request.params.id, request.body || {}),
    )
  })

  router.get("/:id/file", async (request, response) => {
    const payment = paymentService.getById(request.params.id)
    return sendStoredDocument(
      response,
      fileStorage,
      payment,
      "Este pago no tiene el comprobante original guardado.",
    )
  })

  return router
}
