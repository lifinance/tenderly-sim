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

type ResolvedTokenMappings = {
  approval: MappingDescriptor
  balance: MappingDescriptor
}

type PartialMappingInfo = {
  approval?: MappingDescriptor
  balance?: MappingDescriptor
  states: State[]
}

class IncompleteMappingError extends Error {
  constructor(
    message: string,
    readonly partial?: PartialMappingInfo
  ) {
    super(message)
  }
}

const findMapping = (
  states: State[],
  knownMappings: Record<string, { names: string[]; mask: string }>,
  allowLocalEncoding: boolean
): MappingDescriptor | undefined => {
  const matches = states.filter((s) =>
    knownMappings[s.type]?.names.includes(s.name)
  )
  if (matches.length === 0) return undefined

  const first = matches[0]
  const hasConflict = matches.some((s) => s.index !== first.index)
  return buildMappingDescriptor(
    first,
    knownMappings[first.type].mask,
    allowLocalEncoding && !hasConflict
  )
}

const isDirectSolidityContract = (contract: TenderlyContract): boolean => {
  if ((contract.child_contracts?.length ?? 0) > 0) return false
  return contract.language?.toLowerCase() === 'solidity'
}

const extractMappingInfo = (
  contract: TenderlyContract | undefined
): PartialMappingInfo | undefined => {
  const states = contract?.data?.states
  if (!Array.isArray(states)) return undefined

  const allowLocal = isDirectSolidityContract(contract!)
  const approval = findMapping(states, knownAllowanceMappings, allowLocal)
  const balance = findMapping(states, knownBalanceMappings, allowLocal)

  return { approval, balance, states }
}

const toComplete = (
  info: PartialMappingInfo | undefined
): ResolvedTokenMappings | undefined =>
  info?.approval && info.balance
    ? { approval: info.approval, balance: info.balance }
    : undefined

// Rejects when states are missing or incomplete so memoizee evicts the entry
// and neither caches broken results for 24h nor retains raw State[] in memory.
const fetchMappingInfo = async (
  tenderlyConfig: TenderlyConfig,
  chainId: ChainId,
  tokenAddress: string
): Promise<ResolvedTokenMappings> => {
  const publicInfo = extractMappingInfo(
    await getPublicTokenContract(chainId, tokenAddress)
  )
  const completePublic = toComplete(publicInfo)
  if (completePublic !== undefined) return completePublic

  // Omit caller-specific timeoutMs on the shared fetch so one tight timeout
  // does not abort a concurrent caller sharing this in-flight promise.
  const projectConfig =
    tenderlyConfig.timeoutMs === undefined
      ? tenderlyConfig
      : { ...tenderlyConfig, timeoutMs: undefined }
  const projectInfo = extractMappingInfo(
    await getTokenContract(projectConfig)(chainId, tokenAddress)
  )
  const completeProject = toComplete(projectInfo)
  if (completeProject !== undefined) return completeProject

  throw new IncompleteMappingError(
    `Incomplete contract mappings for ${chainId}/${tokenAddress}`,
    projectInfo ?? publicInfo
  )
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

const raceWithTimeout = <T>(
  promise: Promise<T>,
  timeoutMs?: number
): Promise<T> => {
  if (timeoutMs === undefined || timeoutMs === 0) return promise

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new DOMException(
          'The operation was aborted due to timeout',
          'TimeoutError'
        )
      )
    }, timeoutMs)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timer)
  })
}

const throwMissingMappingError = (
  tokenImplementationAddress: string,
  partial?: PartialMappingInfo
): never => {
  if (partial === undefined) {
    throw LifiError({
      message: `Unable to find contract states.`,
      code: ErrorCode.ThirdPartyError,
    })
  }
  if (partial.approval === undefined) {
    logger.warn(
      { service: 'getApprovalMapping', data: partial.states },
      `Unknown approval mapping for token ${tokenImplementationAddress}`
    )
    throw LifiError({
      message: `Unable to find matching mapping in knownAllowanceMappings.`,
      code: ErrorCode.NotProcessableError,
    })
  }
  logger.warn(
    { service: 'getBalanaceMapping', data: partial.states },
    `Unknown balance mapping for token ${tokenImplementationAddress}`
  )
  throw LifiError({
    message: `Unable to find matching mapping in knownBalanceMappings.`,
    code: ErrorCode.NotProcessableError,
  })
}

const assertValidTimeoutMs = (timeoutMs?: number): void => {
  if (
    timeoutMs !== undefined &&
    (!Number.isFinite(timeoutMs) || timeoutMs < 0)
  ) {
    throw new RangeError(`Invalid timeoutMs: ${timeoutMs}`)
  }
}

const resolveTokenMappings = async (
  tenderlyConfig: TenderlyConfig,
  chainId: number,
  tokenImplementationAddress: Lowercase<string>
): Promise<ResolvedTokenMappings> => {
  assertValidTimeoutMs(tenderlyConfig.timeoutMs)

  const sharedPromise = cachedMappingInfo(
    tenderlyConfig,
    chainId,
    tokenImplementationAddress
  ).catch((err: unknown) => {
    // memoizee only evicts a rejected entry on the next tick; evict it now so
    // an immediate retry makes a new request.
    cachedMappingInfo.delete(
      tenderlyConfig,
      chainId,
      tokenImplementationAddress
    )
    throw err
  })
  // Prevent unhandled rejection if caller's timeout wins the race.
  sharedPromise.catch(() => {})

  try {
    const mappings = await raceWithTimeout(
      sharedPromise,
      tenderlyConfig.timeoutMs
    )
    return mappings
  } catch (err) {
    if (err instanceof IncompleteMappingError) {
      throwMissingMappingError(tokenImplementationAddress, err.partial)
    }
    throw err
  }
}

const getImplementationAddress = (
  chainId: number,
  tokenAddress: Lowercase<string>
): Lowercase<string> =>
  knownProxyTokens[chainId]?.[tokenAddress] ?? tokenAddress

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
