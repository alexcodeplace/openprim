import { isManualShipmentError, ManualShipmentError } from '@openprim/commerce-fulfillment'
import { isTransactionCapabilityError } from '@openprim/db'

export { ManualShipmentError }

/** Keep unexpected persistence failures typed and free of query parameters and recipient/proof data. */
export async function manualResult<T>(perform: () => Promise<T>): Promise<T> {
  try { return await perform() }
  catch (error) {
    if (isManualShipmentError(error) || isTransactionCapabilityError(error)) throw error
    throw new ManualShipmentError('SHIPMENT_INTEGRITY')
  }
}
