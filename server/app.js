import express from "express"
import { createErrorHandler } from "./presentation/http/error-handler.js"
import { createInvoiceRouter } from "./presentation/http/routes/invoice-routes.js"
import { createPaymentRouter } from "./presentation/http/routes/payment-routes.js"

export function createApp({
  invoiceService,
  paymentService,
  fileStorage,
  uploadFile,
  googleMailRouter,
  spreadsheetRouter,
  errorHandler = createErrorHandler(),
}) {
  const app = express()
  app.use(express.json({ limit: "1mb" }))

  app.get("/api/health", (_request, response) => response.json({ ok: true }))
  app.use("/api/integrations/google", googleMailRouter)
  app.use("/api/integrations/spreadsheets", spreadsheetRouter)
  app.use(
    "/api/payments",
    createPaymentRouter({ paymentService, fileStorage, uploadFile }),
  )
  app.use(
    "/api/invoices",
    createInvoiceRouter({ invoiceService, fileStorage, uploadFile }),
  )
  app.use(errorHandler)
  return app
}
