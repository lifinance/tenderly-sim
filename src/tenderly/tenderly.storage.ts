import { keccak_256 } from '@noble/hashes/sha3.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { createHash, getHashes } from 'node:crypto'

import { State } from './tenderly.types.contract'

const HAS_KECCAK_256 = getHashes().includes('keccak-256')
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/
const SLOT_HEX_REGEX = /^0x[0-9a-fA-F]{64}$/
const AMOUNT_REGEX = /^(?:0|[1-9][0-9]*|0x[0-9a-fA-F]+)$/
const MAX_UINT256 = (1n << 256n) - 1n
const MAX_UINT96 = (1n << 96n) - 1n

export type MappingDescriptor = {
  mask: string
  slotHex?: string
  maxValue: bigint
}

const extractSlotHex = (
  state: State,
  isSolidity: boolean
): string | undefined => {
  if (!isSolidity || state.storage_location !== 'storage') return undefined
  if (state.offset !== 0 || !SLOT_HEX_REGEX.test(state.index)) return undefined
  return state.index.slice(2).toLowerCase()
}

export const buildMappingDescriptor = (
  state: State,
  mappingMask: string,
  isSolidity: boolean
): MappingDescriptor => ({
  mask: state.name + mappingMask,
  slotHex: extractSlotHex(state, isSolidity),
  maxValue: state.type.includes('uint96') ? MAX_UINT96 : MAX_UINT256,
})

const hashAddressAndSlot = (address: string, slotHex: string): string => {
  const buf = Buffer.alloc(64)
  buf.write(address.slice(2), 12, 20, 'hex')
  buf.write(slotHex, 32, 32, 'hex')
  // Bun's node:crypto lacks Keccak. SHA3-256 uses different padding.
  return HAS_KECCAK_256
    ? createHash('keccak-256').update(buf).digest('hex')
    : bytesToHex(keccak_256(buf))
}

const encodeAmountWord = (
  amount: string,
  maxValue: bigint
): string | undefined => {
  if (!AMOUNT_REGEX.test(amount)) return undefined
  const val = BigInt(amount)
  if (val > maxValue) return undefined
  return `0x${val.toString(16).padStart(64, '0')}`
}

const canEncodeLocally = (
  approval: MappingDescriptor,
  balance: MappingDescriptor,
  ownerAddress: string,
  spenderAddress: string
): boolean =>
  approval.slotHex !== undefined &&
  balance.slotHex !== undefined &&
  ADDRESS_REGEX.test(ownerAddress) &&
  ADDRESS_REGEX.test(spenderAddress)

export const tryEncodeLocalStorage = (
  tokenAddress: string,
  approval: MappingDescriptor,
  balance: MappingDescriptor,
  params: {
    ownerAddress: string
    spenderAddress: string
    amount: string
  }
): Record<string, { storage: Record<string, string> }> | undefined => {
  if (
    !canEncodeLocally(
      approval,
      balance,
      params.ownerAddress,
      params.spenderAddress
    )
  ) {
    return undefined
  }

  const maxValue =
    approval.maxValue < balance.maxValue ? approval.maxValue : balance.maxValue
  const encodedAmount = encodeAmountWord(params.amount, maxValue)
  if (encodedAmount === undefined) return undefined

  const balanceSlot = `0x${hashAddressAndSlot(params.ownerAddress, balance.slotHex!)}`
  const allowanceOuter = hashAddressAndSlot(
    params.ownerAddress,
    approval.slotHex!
  )
  const allowanceSlot = `0x${hashAddressAndSlot(params.spenderAddress, allowanceOuter)}`

  return {
    [tokenAddress]: {
      storage: {
        [allowanceSlot]: encodedAmount,
        [balanceSlot]: encodedAmount,
      },
    },
  }
}
