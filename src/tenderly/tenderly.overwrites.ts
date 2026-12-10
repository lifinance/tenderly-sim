import { ChainId, ErrorCode } from '@lifi/types'
import { LifiError } from '@tenderlysim/common'
import { logger } from '@tenderlysim/logger'
import memoizee from 'memoizee'

import {
  encodeContractStates,
  getPublicTokenContract,
  getTokenContract,
} from './tenderly.api'
import {
  TenderlyConfig,
  knownAllowanceMappings,
  knownBalanceMappings,
  knownProxyTokens,
} from './tenderly.config'
import {
  MappingDescriptor,
  buildMappingDescriptor,
  tryEncodeLocalStorage,
} from './tenderly.storage'
import { State, TenderlyContract } from './tenderly.types.contract'

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

type TokenMappingInfo = {
  approval?: MappingDescriptor
  balance?: MappingDescriptor
  states?: State[]
}

const findMapping = (
  states: State[],
  knownMappings: Record<string, { names: string[]; mask: string }>,
  isSolidity: boolean
): MappingDescriptor | undefined => {
  for (const state of states) {
    const mapping = knownMappings[state.type]
    if (mapping?.names.includes(state.name)) {
      return buildMappingDescriptor(state, mapping.mask, isSolidity)
    }
  }
  return undefined
}

const resolveMappingInfo = (
  states: State[],
  isSolidity: boolean
): TokenMappingInfo => {
  const approval = findMapping(states, knownAllowanceMappings, isSolidity)
  const balance = findMapping(states, knownBalanceMappings, isSolidity)

  if (approval && balance) return { approval, balance }
  return { approval, balance, states }
}

const extractMappingInfo = (
  contract: TenderlyContract | undefined
): TokenMappingInfo | undefined => {
  const states = contract?.data?.states
  if (states === undefined) return undefined
  return resolveMappingInfo(
    states,
    contract!.language?.toLowerCase() === 'solidity'
  )
}

// Rejects when no states are found, so the caller can evict the failed entry
// and the next call retries instead of reusing the failure for 24h.
const fetchMappingInfo = async (
  tenderlyConfig: TenderlyConfig,
  chainId: ChainId,
  tokenAddress: string
): Promise<TokenMappingInfo> => {
  const info =
    extractMappingInfo(
      await getPublicTokenContract(
        chainId,
        tokenAddress,
        tenderlyConfig.timeoutMs
      )
    ) ??
    extractMappingInfo(
      await getTokenContract(tenderlyConfig)(chainId, tokenAddress)
    )
  if (info === undefined) {
    throw new Error(`No contract states for ${chainId}/${tokenAddress}`)
  }
  return info
}

const cachedMappingInfo = memoizee(fetchMappingInfo, {
  promise: true,
  maxAge: 24 * 60 * 60 * 1000, // 24h
  max: 1000, // least recently used entries are dropped beyond this
  // Key on values, not on the config object's identity. The access key is part
  // of the key so one credential's failed project lookup never fails another's.
  normalizer: ([{ accessKey, user, project }, chainId, tokenAddress]) =>
    JSON.stringify([accessKey, user, project, chainId, tokenAddress]),
})

const getContractMappingInfo = (
  tenderlyConfig: TenderlyConfig,
  chainId: ChainId,
  tokenAddress: string
): Promise<TokenMappingInfo | undefined> =>
  cachedMappingInfo(tenderlyConfig, chainId, tokenAddress).catch(() => {
    // memoizee only evicts a rejected entry on the next tick; evict it now so
    // an immediate retry makes a new request.
    cachedMappingInfo.delete(tenderlyConfig, chainId, tokenAddress)
    return undefined
  })

const requireMapping = (
  descriptor: MappingDescriptor | undefined,
  states: State[] | undefined,
  service: string,
  warningMessage: string,
  errorMessage: string
): MappingDescriptor => {
  if (descriptor !== undefined) return descriptor
  logger.warn({ service, data: states }, warningMessage)
  throw LifiError({
    message: errorMessage,
    code: ErrorCode.NotProcessableError,
  })
}

const getImplementationAddress = (
  chainId: number,
  tokenAddress: Lowercase<string>
): Lowercase<string> =>
  knownProxyTokens[chainId]?.[tokenAddress] ?? tokenAddress

const resolveTokenMappings = async (
  tenderlyConfig: TenderlyConfig,
  chainId: number,
  tokenImplementationAddress: Lowercase<string>
) => {
  const mappingInfo = await getContractMappingInfo(
    tenderlyConfig,
    chainId,
    tokenImplementationAddress
  )
  if (mappingInfo === undefined) {
    throw LifiError({
      message: `Unable to find contract states.`,
      code: ErrorCode.ThirdPartyError,
    })
  }

  const approval = requireMapping(
    mappingInfo.approval,
    mappingInfo.states,
    'getApprovalMapping',
    `Unknown approval mapping for token ${tokenImplementationAddress}`,
    `Unable to find matching mapping in knownAllowanceMappings.`
  )
  const balance = requireMapping(
    mappingInfo.balance,
    mappingInfo.states,
    'getBalanaceMapping',
    `Unknown balance mapping for token ${tokenImplementationAddress}`,
    `Unable to find matching mapping in knownBalanceMappings.`
  )
  return { approval, balance }
}

export const getTokenOverwrite =
  (tenderlyConfig: TenderlyConfig) =>
  async (params: {
    chainId: number
    tokenAddress: string
    amount: string
    ownerAddress: string
    spenderAddress: string
  }) => {
    if (params.tokenAddress === ZERO_ADDRESS) {
      return {}
    }

    const tokenImplementationAddress = getImplementationAddress(
      params.chainId,
      params.tokenAddress.toLowerCase() as Lowercase<string>
    )
    const { approval, balance } = await resolveTokenMappings(
      tenderlyConfig,
      params.chainId,
      tokenImplementationAddress
    )

    const localEncoded = tryEncodeLocalStorage(
      params.tokenAddress,
      approval,
      balance,
      params
    )
    if (localEncoded !== undefined) {
      return localEncoded
    }

    const approvalKey = approval.mask
      .replace('OWNER_ADDRESS', params.ownerAddress)
      .replace('SPENDER_ADDRESS', params.spenderAddress)
    const balanceKey = balance.mask.replace(
      'OWNER_ADDRESS',
      params.ownerAddress
    )

    return encodeContractStates(tenderlyConfig)(
      params.chainId,
      params.tokenAddress,
      tokenImplementationAddress,
      {
        [approvalKey]: params.amount,
        [balanceKey]: params.amount,
      }
    )
  }
