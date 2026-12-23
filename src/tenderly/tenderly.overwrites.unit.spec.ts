import { ChainId } from '@lifi/types'
import { beforeEach, describe, expect, it, mock } from 'bun:test'

import { getTokenOverwrite } from './tenderly.overwrites'
import { simulate } from './tenderly.simulate'

const get = mock()
const post = mock()

await mock.module('@tenderlysim/http', () => ({
  http: () => ({ get, post }),
}))

const states = [
  { name: '_balances', type: 'mapping (address => uint256)' },
  {
    name: '_allowances',
    type: 'mapping (address => mapping (address => uint256))',
  },
]

const overwriteParams = (tokenAddress: string) => ({
  chainId: 1,
  tokenAddress,
  amount: '1',
  ownerAddress: '0xowner',
  spenderAddress: '0xspender',
})

// A new object per call, like consumers that build the config per request.
const config = (accessKey = 'key') => ({
  accessKey,
  user: 'user',
  project: 'project',
})

describe('getTokenOverwrite', () => {
  beforeEach(() => {
    get.mockReset()
    post.mockReset()
    post.mockImplementation(async (_url, request) => ({
      data: {
        stateOverrides: {
          [Object.keys(request.stateOverrides)[0]]: { value: {} },
        },
      },
    }))
  })
  it('fetches contract states once per token across config objects', async () => {
    get.mockResolvedValue({ data: { data: { states } } })

    await getTokenOverwrite(config())(overwriteParams('0xaaa'))
    await getTokenOverwrite(config())(overwriteParams('0xaaa'))

    expect(get).toHaveBeenCalledTimes(1)
  })

  it('isolates successful project lookups by credential', async () => {
    get.mockImplementation(async (url: string) =>
      url.includes('public-contracts')
        ? { data: {} }
        : { data: { contract: { data: { states } } } }
    )
    const params = overwriteParams('0xabc123')
    await getTokenOverwrite(config('first'))(params)
    await getTokenOverwrite(config('second'))(params)
    await getTokenOverwrite(config('first'))(params)

    expect(get).toHaveBeenCalledTimes(4)
    expect(get.mock.calls[1][1].headers['X-Access-Key']).toBe('first')
    expect(get.mock.calls[3][1].headers['X-Access-Key']).toBe('second')
  })

  it('does not share a failed lookup across access keys', async () => {
    // Public lookup misses; the project lookup fails for the bad key only.
    get.mockImplementation(
      async (url: string, options?: { headers: Record<string, string> }) => {
        if (url.includes('public-contracts')) return { data: {} }
        if (options?.headers['X-Access-Key'] === 'bad') throw new Error('401')
        return { data: { contract: { data: { states } } } }
      }
    )

    const [bad, good] = await Promise.allSettled([
      getTokenOverwrite(config('bad'))(overwriteParams('0xccc')),
      getTokenOverwrite(config('good'))(overwriteParams('0xccc')),
    ])

    expect(bad.status).toBe('rejected')
    expect(good.status).toBe('fulfilled')
  })

  it('retries immediately after a failed lookup instead of reusing the failure', async () => {
    get.mockRejectedValue(new Error('network'))
    await expect(
      getTokenOverwrite(config())(overwriteParams('0xbbb'))
    ).rejects.toMatchObject({ message: 'Unable to find contract states.' })
    // public + project endpoint
    expect(get).toHaveBeenCalledTimes(2)

    get.mockReset()
    get.mockResolvedValue({ data: { data: { states } } })
    await getTokenOverwrite(config())(overwriteParams('0xbbb'))

    expect(get).toHaveBeenCalledTimes(1)
  })

  it('computes Solidity storage slots locally without calling encode-states', async () => {
    const solidityStates = [
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000002',
      },
      {
        name: 'allowed',
        type: 'mapping (address => mapping (address => uint256))',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000005',
      },
    ]
    get.mockResolvedValue({
      data: { language: 'solidity', data: { states: solidityStates } },
    })

    const owner = '0x0000000000000000000000000000000000000001'
    const spender = '0x0000000000000000000000000000000000000002'
    const result = await getTokenOverwrite(config())({
      chainId: 1,
      tokenAddress: '0xddd0000000000000000000000000000000000001',
      amount: '1000000',
      ownerAddress: owner,
      spenderAddress: spender,
    })

    expect(post).not.toHaveBeenCalled()
    // keccak256(abi.encode(address(1), uint256(2)))
    const expectedBalanceSlot =
      '0xe90b7bceb6e7df5418fb78d8ee546e97c83a08bbccc01a0644d599ccd2a7c2e0'
    // keccak256(abi.encode(address(2), keccak256(abi.encode(address(1), uint256(5)))))
    const expectedAllowanceSlot =
      '0xf5420ca259a62a5d01b98236cad4b6c63e18c1c4aeae10e9ea108330f776d479'
    const expectedAmount =
      '0x00000000000000000000000000000000000000000000000000000000000f4240'

    expect(result).toEqual({
      '0xddd0000000000000000000000000000000000001': {
        storage: {
          [expectedBalanceSlot]: expectedAmount,
          [expectedAllowanceSlot]: expectedAmount,
        },
      },
    })
  })

  it('falls back to encode-states for non-Solidity contracts', async () => {
    const vyperStates = [
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000002',
      },
      {
        name: 'allowed',
        type: 'mapping (address => mapping (address => uint256))',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000005',
      },
    ]
    get.mockResolvedValue({
      data: { language: 'vyper', data: { states: vyperStates } },
    })

    await getTokenOverwrite(config())({
      chainId: 1,
      tokenAddress: '0xddd0000000000000000000000000000000000002',
      amount: '1000000',
      ownerAddress: '0x0000000000000000000000000000000000000001',
      spenderAddress: '0x0000000000000000000000000000000000000002',
    })

    expect(post).toHaveBeenCalledTimes(1)
  })

  it('falls back to encode-states for empty or non-numeric amount', async () => {
    const solidityStates = [
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000002',
      },
      {
        name: 'allowed',
        type: 'mapping (address => mapping (address => uint256))',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000005',
      },
    ]
    get.mockResolvedValue({
      data: { language: 'solidity', data: { states: solidityStates } },
    })

    await getTokenOverwrite(config())({
      chainId: 1,
      tokenAddress: '0xddd0000000000000000000000000000000000003',
      amount: '',
      ownerAddress: '0x0000000000000000000000000000000000000001',
      spenderAddress: '0x0000000000000000000000000000000000000002',
    })

    expect(post).toHaveBeenCalledTimes(1)
  })

  it('caches project-only contracts without re-fetching public-contracts', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.includes('public-contracts')) return { data: {} }
      return { data: { contract: { data: { states } } } }
    })

    await getTokenOverwrite(config())(overwriteParams('0xeee'))
    await getTokenOverwrite(config())(overwriteParams('0xeee'))

    // 1 public miss + 1 project hit on first call; 0 calls on second
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('falls back to project lookup and does not cache when public states are incomplete', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.includes('public-contracts')) {
        return {
          data: {
            language: 'solidity',
            data: { states: [{ name: 'owner', type: 'address' }] },
          },
        }
      }
      return { data: { contract: { data: { states } } } }
    })

    await getTokenOverwrite(config())(overwriteParams('0xfff1'))
    await getTokenOverwrite(config())(overwriteParams('0xfff1'))

    // 1 incomplete public + 1 complete project on first call; 0 calls on second
    expect(get).toHaveBeenCalledTimes(2)
  })

  it('falls back to encode-states when compilation unit has conflicting mapping slots', async () => {
    const collidingStates = [
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000001',
      },
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000002',
      },
      {
        name: 'allowed',
        type: 'mapping (address => mapping (address => uint256))',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000005',
      },
    ]
    get.mockResolvedValue({
      data: { language: 'solidity', data: { states: collidingStates } },
    })

    await getTokenOverwrite(config())({
      chainId: 1,
      tokenAddress: '0xddd0000000000000000000000000000000000004',
      amount: '1000',
      ownerAddress: '0x0000000000000000000000000000000000000001',
      spenderAddress: '0x0000000000000000000000000000000000000002',
    })

    expect(post).toHaveBeenCalledTimes(1)
  })

  it('falls back to encode-states when contract has child_contracts (proxy)', async () => {
    const proxyStates = [
      {
        name: 'balances',
        type: 'mapping (address => uint256)',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000002',
      },
      {
        name: 'allowed',
        type: 'mapping (address => mapping (address => uint256))',
        storage_location: 'storage',
        offset: 0,
        index:
          '0x0000000000000000000000000000000000000000000000000000000000000005',
      },
    ]
    get.mockResolvedValue({
      data: {
        language: 'solidity',
        child_contracts: [{ id: '1', address: '0ximpl', network_id: '1' }],
        data: { states: proxyStates },
      },
    })

    await getTokenOverwrite(config())({
      chainId: 1,
      tokenAddress: '0xddd0000000000000000000000000000000000005',
      amount: '1000',
      ownerAddress: '0x0000000000000000000000000000000000000001',
      spenderAddress: '0x0000000000000000000000000000000000000002',
    })

    expect(post).toHaveBeenCalledTimes(1)
  })

  it('does not let a short caller timeout abort a concurrent caller sharing the cache fill', async () => {
    get.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ data: { data: { states } } }), 60)
        )
    )

    const [fast, slow] = await Promise.allSettled([
      getTokenOverwrite({ ...config(), timeoutMs: 10 })(
        overwriteParams('0xfff2')
      ),
      getTokenOverwrite({ ...config(), timeoutMs: 500 })(
        overwriteParams('0xfff2')
      ),
    ])

    expect(fast.status).toBe('rejected')
    expect(slow.status).toBe('fulfilled')
  })

  it('falls through to project lookup when public states is null', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.includes('public-contracts')) {
        return { data: { language: 'solidity', data: { states: null } } }
      }
      return { data: { contract: { data: { states } } } }
    })

    await getTokenOverwrite(config())(overwriteParams('0xfff3'))

    expect(get).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid timeoutMs before starting any HTTP lookup', async () => {
    await expect(
      getTokenOverwrite({ ...config(), timeoutMs: -1 })(
        overwriteParams('0xfff4')
      )
    ).rejects.toBeInstanceOf(RangeError)
    expect(get).not.toHaveBeenCalled()
  })
})

describe('simulate options', () => {
  beforeEach(() => {
    get.mockReset()
    post.mockReset()
    post.mockResolvedValue({
      data: {
        simulation: { id: 'sim-1', status: true },
        transaction: {},
      },
    })
  })
  const quote = {
    fromToken: '0x0000000000000000000000000000000000000000',
    toToken: '0x0000000000000000000000000000000000000000',
    fromChain: ChainId.ETH,
    fromAmount: 1n,
    transactionRequest: {
      from: '0x0000000000000000000000000000000000000001',
      to: '0x0000000000000000000000000000000000000002',
      chainId: ChainId.ETH,
      data: '0x',
      gasPrice: '1',
      gasLimit: '21000',
      value: '0',
    },
  }

  it('defaults to full simulation with save and save_if_fails enabled', async () => {
    await simulate(config())(quote)

    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('/simulate'),
      expect.objectContaining({
        save: true,
        save_if_fails: true,
        simulation_type: 'full',
      }),
      expect.anything()
    )
  })

  it('forwards custom simulation options and omits link when unsaved', async () => {
    const res = await simulate(config())(quote, undefined, {
      save: false,
      saveIfFails: true,
      simulationType: 'quick',
    })

    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('/simulate'),
      expect.objectContaining({
        save: false,
        save_if_fails: true,
        simulation_type: 'quick',
      }),
      expect.anything()
    )
    expect(res.link).toBeUndefined()
  })

  it('forwards optional timeoutMs from TenderlyConfig', async () => {
    await simulate({ ...config(), timeoutMs: 5000 })(quote)

    expect(post).toHaveBeenCalledWith(
      expect.stringContaining('/simulate'),
      expect.anything(),
      expect.objectContaining({ timeoutMs: 5000 })
    )
  })
})
