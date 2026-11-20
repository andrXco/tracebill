import * as repository from "./infrastructure/persistence/sqlite/database.js"
import {
  extractInvoice,
  extractPaymentProof,
} from "./infrastructure/documents/extractor.js"
import { createFileStorage } from "./infrastructure/filesystem/file-storage.js"
import { createInvoiceService } from "./application/invoice-service.js"
import { createPaymentService } from "./application/payment-service.js"
import { createUploadMiddleware } from "./presentation/http/upload-middleware.js"
import {
  createGoogleMailRouter,
  startGoogleMailSyncScheduler,
} from "./integrations/google/gmail-router.js"
import { createSpreadsheetIntegrationsRouter } from "./integrations/google/sheets-router.js"

export function createDependencies() {
  const fileStorage = createFileStorage({ uploadDir: repository.uploadDir })
  const invoiceService = createInvoiceService({
    repository,
    extractor: (file) => extractInvoice(file, repository.dataDir),
    fileStorage,
  })
  const paymentService = createPaymentService({
    repository,
    extractor: (file) => extractPaymentProof(file, repository.dataDir),
    fileStorage,
  })

  return {
    invoiceService,
    paymentService,
    fileStorage,
    uploadFile: createUploadMiddleware(),
    googleMailRouter: createGoogleMailRouter(),
    spreadsheetRouter: createSpreadsheetIntegrationsRouter({
      listInvoices: repository.listInvoices,
      listPayments: repository.listPayments,
    }),
    startBackgroundTasks: startGoogleMailSyncScheduler,
  }
}
