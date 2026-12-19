import { ChainId, ErrorCode } from '@lifi/types'
import { LifiError, getErrorMessage, isLifiError } from '@tenderlysim/common'
import { HttpResponse, http } from '@tenderlysim/http'
import { logger } from '@tenderlysim/logger'

import {
  TENDERLY_BASE_URL,
  TENDERLY_CHAINS,
  TENDERLY_REQUEST_HEADERS,
  TenderlyConfig,
  projectBaseUrl,
} from './tenderly.config'
import {
  TenderlySimulationResponse,
  TenderlyTransactionResponse,
} from './tenderly.types'
import {
  TenderlyContract,
  TenderlyProjectContract,
} from './tenderly.types.contract'

export const getTokenContract =
  (tenderlyConfig: TenderlyConfig) =>
  async (
    chainId: ChainId,
    tokenAddress: string
  ): Promise<TenderlyContract | undefined> => {
    const url = `${projectBaseUrl(tenderlyConfig)}/contract/${chainId}/${tokenAddress}`
    try {
      const result = await http().get<TenderlyProjectContract>(url, {
        headers: TENDERLY_REQUEST_HEADERS(tenderlyConfig.accessKey),
        timeoutMs: tenderlyConfig.timeoutMs,
      })
      return result.data.contract
    } catch (e) {
      logger.warn(`[tenderly] getTokenContract failed ${String(e)}`)
      return undefined
    }
  }

export const getPublicTokenContract = async (
  chainId: ChainId,
  tokenAddress: string,
  timeoutMs?: number
): Promise<TenderlyContract | undefined> => {
  const url = `${TENDERLY_BASE_URL}public-contracts/${chainId}/${tokenAddress}`
  try {
    const result = await http().get<TenderlyContract>(
      url,
      timeoutMs === undefined ? undefined : { timeoutMs }
    )
    return result.data
  } catch (e) {
    logger.warn(`[tenderly] getPublicTokenContract failed ${String(e)}`)
    return undefined
  }
}

export const encodeContractStates =
  (tenderlyConfig: TenderlyConfig) =>
  async (
    chainId: ChainId,
    tokenAddress: string,
    tokenImplementationAddress: string,
    mappings: Record<string, string>
  ) => {
    const url = `${projectBaseUrl(tenderlyConfig)}/contracts/encode-states`
    const request = {
      networkID: chainId.toString(),
      stateOverrides: {
        [tokenImplementationAddress]: {
          value: mappings,
        },
      },
    }

    const encodedState = await http().post<{
      stateOverrides: Record<string, { value: Record<string, string> }>
    }>(url, request, {
      headers: TENDERLY_REQUEST_HEADERS(tenderlyConfig.accessKey),
      timeoutMs: tenderlyConfig.timeoutMs,
    })

    return {
      [tokenAddress]: {
        storage:
          encodedState.data.stateOverrides[tokenImplementationAddress].value,
      },
    }
  }

export const simulateTransaction =
  (tenderlyConfig: TenderlyConfig) => async (data: Record<string, unknown>) => {
    const url = `${projectBaseUrl(tenderlyConfig)}/simulate`
    const result = await http().post<TenderlySimulationResponse>(url, data, {
      headers: TENDERLY_REQUEST_HEADERS(tenderlyConfig.accessKey),
      timeoutMs: tenderlyConfig.timeoutMs,
    })
    const isSaved =
      Boolean(result.data.simulation.id) &&
      (Boolean(data.save) ||
        (!result.data.simulation.status && Boolean(data.save_if_fails)))
    const link = isSaved
      ? `https://dashboard.tenderly.co/${tenderlyConfig.user}/${tenderlyConfig.project}/simulator/${result.data.simulation.id}`
      : undefined

    return {
      ...result.data,
      link,
    }
  }

const validateTransactionDetailsResponse = (
  response: HttpResponse<TenderlyTransactionResponse>
) => {
  if (response.status === 401) {
    throw LifiError({
      message: 'Get transaction information call is Unauthorized',
      code: ErrorCode.UnauthorizedError,
    })
  }

  if (response.status == 404) {
    throw LifiError({
      message: 'The tx was not found by Tenderly',
      code: ErrorCode.NotFoundError,
    })
  }
}

export const getTransactionDetails =
  (tenderlyConfig: TenderlyConfig) =>
  async (
    txHash: string,
    chainId: ChainId
  ): Promise<TenderlyTransactionResponse> => {
    if (!TENDERLY_CHAINS.includes(chainId)) {
      throw LifiError({
        message: 'The requested tx chain is not supported by Tenderly',
        code: ErrorCode.NotProcessableError,
      })
    }

    try {
      const response = await http().get<TenderlyTransactionResponse>(
        `${TENDERLY_BASE_URL}account/${tenderlyConfig.user}/project/${tenderlyConfig.project}/network/${chainId}/transaction/${txHash}`,
        {
          headers: TENDERLY_REQUEST_HEADERS(tenderlyConfig.accessKey),
          timeoutMs: tenderlyConfig.timeoutMs,
        }
      )

      validateTransactionDetailsResponse(response)

      return response.data
    } catch (error) {
      logger.warn(
        `[tenderly] Get transaction information call failed: ${getErrorMessage(
          error
        )}`
      )
      if (isLifiError(error)) throw error
      throw LifiError({
        message: 'The getTransactionDetails call failed',
        code: ErrorCode.ThirdPartyError,
      })
    }
  }
