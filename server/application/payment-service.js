import path from "node:path"
import { ApplicationError } from "./application-error.js"

const reviewStates = ["Recibida", "En revisión", "Aprobada"]

function invalid(message, status = 422) {
  throw new ApplicationError(message, status)
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function validIsoDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  )
  return (
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3])
  )
}

export function createPaymentService({ repository, extractor, fileStorage }) {
  return {
    async extract(file) {
      if (!file) invalid("Seleccione un comprobante PDF o XML.", 400)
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
          "El cuerpo debe contener los datos revisados del comprobante.",
          400,
        )
      if (!String(payload.supplierName || "").trim())
        invalid("El proveedor es obligatorio.")

      const paymentDate = String(payload.paymentDate || "").trim()
      if (!validIsoDate(paymentDate))
        invalid("La fecha del comprobante es obligatoria y debe ser válida.")
      const amount = Number(payload.amount)
      if (!Number.isFinite(amount) || amount <= 0)
        invalid("El valor pagado debe ser mayor que cero.")
      const currency = String(payload.currency || "COP")
        .trim()
        .toUpperCase()
      if (!/^[A-Z]{3}$/.test(currency))
        invalid("La moneda debe ser un código de tres letras.")
      const status = payload.status || "Recibida"
      if (!reviewStates.includes(status))
        invalid("Estado de revisión no válido.")

      const sourceRef = String(payload.sourceRef || "")
      if (!sourceRef) invalid("Adjunte el comprobante que respalda este pago.")
      if (!/^[0-9a-f-]{36}$/i.test(sourceRef))
        invalid("Referencia de archivo no válida.", 400)
      const storedFileName = await fileStorage.findExtracted(sourceRef)
      if (!storedFileName)
        invalid(
          "El archivo de origen ya no está disponible. Vuelva a cargarlo.",
          400,
        )

      try {
        return repository.savePayment({
          ...payload,
          paymentDate,
          paymentReference: String(payload.paymentReference || "").trim(),
          supplierName: String(payload.supplierName).trim(),
          supplierNit: String(payload.supplierNit || "").trim(),
          currency,
          amount,
          description: String(payload.description || "").trim(),
          paymentMethod: String(payload.paymentMethod || "").trim(),
          status,
          sourceRef,
          storedFileName,
          originalFileName: String(payload.originalFileName || ""),
          fieldStates: isObject(payload.fieldStates) ? payload.fieldStates : {},
        })
      } catch (error) {
        if (error?.code === "SQLITE_CONSTRAINT_UNIQUE") {
          throw new ApplicationError(
            "Ese adjunto de Gmail ya se registró como pago.",
            409,
          )
        }
        throw error
      }
    },

    list() {
      return repository.listPayments()
    },

    update(id, payload = {}) {
      const current = repository.getPayment(id)
      if (!current) invalid("No encontramos este pago.", 404)
      if (payload.status && !reviewStates.includes(payload.status))
        invalid("Estado de revisión no válido.")
      const amount =
        payload.amount == null ? current.amount : Number(payload.amount)
      if (!Number.isFinite(amount) || amount <= 0)
        invalid("El valor pagado debe ser mayor que cero.")
      const paymentDate = String(payload.paymentDate ?? current.paymentDate)
      if (!validIsoDate(paymentDate))
        invalid("La fecha del comprobante debe ser válida.")
      if (payload.supplierName != null && !String(payload.supplierName).trim())
        invalid("El proveedor es obligatorio.")
      const currency =
        payload.currency == null
          ? current.currency
          : String(payload.currency).trim().toUpperCase()
      if (!/^[A-Z]{3}$/.test(currency))
        invalid("La moneda debe ser un código de tres letras.")

      return repository.updatePayment(id, {
        status: payload.status,
        amount,
        paymentDate,
        paymentReference:
          payload.paymentReference == null
            ? undefined
            : String(payload.paymentReference).trim(),
        supplierName:
          payload.supplierName == null
            ? undefined
            : String(payload.supplierName).trim(),
        supplierNit:
          payload.supplierNit == null
            ? undefined
            : String(payload.supplierNit).trim(),
        currency: payload.currency == null ? undefined : currency,
        category: payload.category,
        description: payload.description,
        paymentMethod:
          payload.paymentMethod == null
            ? undefined
            : String(payload.paymentMethod).trim(),
      })
    },

    getById(id) {
      return repository.getPayment(id)
    },
  }
}
