import multer from "multer"

export function createErrorHandler({ logger = console } = {}) {
  return (error, _request, response, _next) => {
    logger.error(error)
    const isUploadError = error instanceof multer.MulterError
    const status = isUploadError
      ? error.code === "LIMIT_FILE_SIZE"
        ? 413
        : 400
      : Number(error?.status) || 400
    const message = isUploadError
      ? error.code === "LIMIT_FILE_SIZE"
        ? "El archivo supera el límite de 10 MB."
        : "No se pudo recibir el archivo."
      : error?.message || "Ocurrió un error al procesar la factura."
    response.status(status).json({ error: message })
  }
}
