import path from "node:path"
import { ApplicationError } from "./application-error.js"

const reviewStates = ["Recibida", "En revisión", "Aprobada"]
const paymentStates = ["unpaid", "partial", "paid"]
const documentTypes = ["invoice", "receipt"]

function invalid(message, status = 422) {
  throw new ApplicationError(message, status)
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function uniqueAttachmentError(error) {
  if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") {
    throw new ApplicationError(
      "Ese adjunto de Gmail ya se registró como factura.",
      409,
    )
  }
  throw error
}

export function createInvoiceService({ repository, extractor, fileStorage }) {
  return {
    async extract(file) {
      if (!file) invalid("Seleccione un archivo XML o PDF.", 400)
      const extraction = await extractor(file)
      const storedFile = await fileStorage.store(file)
      return {
        ...extraction,
        sourceRef: storedFile.sourceRef,
        originalFileName: path.basename(file.originalname),
        fileSize: file.size,
      }
    },

    async create(payload) {
      if (!isObject(payload))
        invalid(
          "El cuerpo debe contener los datos revisados de la factura.",
          400,
        )
      if (!String(payload.invoiceNumber || "").trim())
        invalid("El número de factura es obligatorio.")
      if (!String(payload.supplierName || "").trim())
        invalid("El proveedor es obligatorio.")

      const total = Number(payload.total)
      if (!Number.isFinite(total) || total < 0)
        invalid("El valor total debe ser un número válido.")

      const documentType = payload.documentType || "invoice"
      const paymentStatus = payload.paymentStatus || "unpaid"
      const amountPaid = Number(payload.amountPaid || 0)
      if (!documentTypes.includes(documentType))
        invalid("Tipo de documento no válido.")
      if (!paymentStates.includes(paymentStatus))
        invalid("Estado de pago no válido.")
      if (
        !Number.isFinite(amountPaid) ||
        amountPaid < 0 ||
        amountPaid > total ||
        (paymentStatus === "unpaid" && amountPaid !== 0) ||
        (paymentStatus === "partial" &&
          (amountPaid <= 0 || amountPaid >= total)) ||
        (paymentStatus === "paid" && amountPaid !== total)
      ) {
        invalid("Revisa el valor pagado y el estado de pago seleccionado.")
      }

      const sourceRef = String(payload.sourceRef || "")
      let storedFileName = null
      if (sourceRef) {
        if (!/^[0-9a-f-]{36}$/i.test(sourceRef))
          invalid("Referencia de archivo no válida.", 400)
        storedFileName = await fileStorage.findExtracted(sourceRef)
        if (!storedFileName)
          invalid(
            "El archivo de origen ya no está disponible. Vuelva a cargarlo.",
            400,
          )
      }

      try {
        return repository.saveInvoice({
          ...payload,
          invoiceNumber: String(payload.invoiceNumber).trim(),
          supplierName: String(payload.supplierName).trim(),
          supplierNit: String(payload.supplierNit || "").trim(),
          cufe: String(payload.cufe || "").trim(),
          issueDate: String(payload.issueDate || "").trim(),
          dueDate: String(payload.dueDate || "").trim(),
          total,
          subtotal:
            payload.subtotal === "" || payload.subtotal == null
              ? null
              : Number(payload.subtotal),
          taxTotal:
            payload.taxTotal === "" || payload.taxTotal == null
              ? null
              : Number(payload.taxTotal),
          taxes: Array.isArray(payload.taxes) ? payload.taxes : [],
          items: Array.isArray(payload.items) ? payload.items : [],
          documentType,
          paymentStatus,
          amountPaid,
          sourceRef,
          storedFileName,
          originalFileName: String(payload.originalFileName || ""),
          fieldStates: isObject(payload.fieldStates) ? payload.fieldStates : {},
        })
      } catch (error) {
        uniqueAttachmentError(error)
      }
    },

    list() {
      return repository.listInvoices()
    },

    update(id, payload = {}) {
      const { status, paymentStatus, amountPaid, paymentMethod } = payload
      if (status && !reviewStates.includes(status))
        invalid("Estado de revisión no válido.")
      if (paymentStatus && !paymentStates.includes(paymentStatus))
        invalid("Estado de pago no válido.")
      if (
        amountPaid != null &&
        (!Number.isFinite(Number(amountPaid)) || Number(amountPaid) < 0)
      ) {
        invalid("El valor pagado no es válido.")
      }

      const current = repository.getInvoice(id)
      if (
        amountPaid != null &&
        current &&
        Number(amountPaid) > Number(current.total)
      ) {
        invalid("El valor pagado no puede superar el total de la factura.")
      }
      const nextStatus = paymentStatus || current?.paymentStatus
      const nextAmount =
        amountPaid == null
          ? nextStatus === "paid"
            ? current?.total
            : nextStatus === "unpaid"
              ? 0
              : current?.amountPaid
          : Number(amountPaid)
      if (
        current &&
        ((nextStatus === "partial" &&
          (nextAmount <= 0 || nextAmount >= current.total)) ||
          (nextStatus === "paid" && nextAmount !== current.total) ||
          (nextStatus === "unpaid" && nextAmount !== 0))
      ) {
        invalid("El valor pagado debe coincidir con el estado de pago.")
      }

      return repository.updateInvoice(id, {
        status,
        paymentStatus,
        amountPaid: nextAmount,
        paymentMethod,
      })
    },

    getById(id) {
      return repository.getInvoice(id)
    },
  }
}
