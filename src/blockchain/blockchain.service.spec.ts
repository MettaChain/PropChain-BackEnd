import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException, InternalServerErrorException } from '@nestjs/common';
import { BlockchainService } from './blockchain.service';
import { PrismaService } from '../database/prisma.service';
import {
  RecordTransactionOnBlockchainDto,
  BlockchainNetwork,
  VerifyBlockchainTransactionDto,
} from './dto/blockchain.dto';
import { BlockchainErrorClassifier } from './errors/blockchain-error';

describe('BlockchainService', () => {
  let service: BlockchainService;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let configService: ConfigService;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let prismaService: PrismaService;

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: unknown) => {
      const config: Record<string, unknown> = {
        BLOCKCHAIN_ENABLED: 'true',
        BLOCKCHAIN_NETWORK: BlockchainNetwork.SEPOLIA,
        BLOCKCHAIN_RPC_URL: 'https://sepolia.infura.io/v3/test',
        BLOCKCHAIN_CONTRACT_ADDRESS: '0x1234567890123456789012345678901234567890',
        BLOCKCHAIN_PRIVATE_KEY: 'test-private-key',
      };
      return config[key] ?? defaultValue;
    }),
  };

  const mockPrismaService = {
    transaction: {
      findUnique: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
    },
    transactionHistory: {
      create: jest.fn(),
    },
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlockchainService,
        { provide: ConfigService, useValue: mockConfigService },
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<BlockchainService>(BlockchainService);
    configService = module.get<ConfigService>(ConfigService);
    prismaService = module.get<PrismaService>(PrismaService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe('generateBlockchainHash', () => {
    it('should generate a consistent keccak256-like hash', () => {
      const data = {
        transactionId: 'tx-123',
        propertyId: 'prop-456',
        buyerAddress: '0xBuyer',
        sellerAddress: '0xSeller',
        amount: 1000,
        timestamp: 1716812345678,
      };

      const hash1 = service.generateBlockchainHash(data);
      const hash2 = service.generateBlockchainHash(data);

      expect(hash1).toBe(hash2);
      expect(hash1).toMatch(/^0x[a-f0-9]{64}$/);
    });

    it('should produce different hashes for different data', () => {
      const ts = 1716812345678;
      const data1 = {
        transactionId: 'tx-123',
        propertyId: 'prop-456',
        buyerAddress: '0xBuyer',
        sellerAddress: '0xSeller',
        amount: 1000,
        timestamp: ts,
      };

      const data2 = {
        transactionId: 'tx-124',
        propertyId: 'prop-456',
        buyerAddress: '0xBuyer',
        sellerAddress: '0xSeller',
        amount: 1000,
        timestamp: ts,
      };

      const hash1 = service.generateBlockchainHash(data1);
      const hash2 = service.generateBlockchainHash(data2);

      expect(hash1).not.toBe(hash2);
    });

    it('should handle address normalization', () => {
      const ts = 1716812345678;
      const data1 = {
        transactionId: 'tx-123',
        propertyId: 'prop-456',
        buyerAddress: '0xBUYER',
        sellerAddress: '0xSELLER',
        amount: 1000,
        timestamp: ts,
      };

      const data2 = {
        transactionId: 'tx-123',
        propertyId: 'prop-456',
        buyerAddress: '0xbuyer',
        sellerAddress: '0xseller',
        amount: 1000,
        timestamp: ts,
      };

      const hash1 = service.generateBlockchainHash(data1);
      const hash2 = service.generateBlockchainHash(data2);

      expect(hash1).toBe(hash2);
    });
  });

  describe('generateDocumentHash', () => {
    it('should generate SHA256 hash for documents', () => {
      const content = 'test document content';
      const hash = service.generateDocumentHash(content);

      expect(hash).toMatch(/^0x[a-f0-9]{64}$/);
    });

    it('should generate consistent hashes for same content', () => {
      const content = 'test document content';
      const hash1 = service.generateDocumentHash(content);
      const hash2 = service.generateDocumentHash(content);

      expect(hash1).toBe(hash2);
    });
  });

  describe('recordTransactionOnBlockchain', () => {
    const validDto: RecordTransactionOnBlockchainDto = {
      transactionId: 'tx-123',
      propertyId: 'prop-456',
      buyerAddress: '0x1234567890123456789012345678901234567890',
      sellerAddress: '0x0987654321098765432109876543210987654321',
      amount: 1000,
    };

    it('should validate required fields - reject missing transactionId', async () => {
      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, transactionId: '' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should validate required fields - reject missing propertyId', async () => {
      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, propertyId: '' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should validate buyer address format', async () => {
      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, buyerAddress: 'invalid-address' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should validate seller address format', async () => {
      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, sellerAddress: 'invalid-address' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should validate amount is positive', async () => {
      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, amount: 0 }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.recordTransactionOnBlockchain({ ...validDto, amount: -100 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject recording for non-existent transaction', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue(null);

      await expect(service.recordTransactionOnBlockchain(validDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should reject recording for non-COMPLETED transaction', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-123',
        status: 'PENDING',
      });

      await expect(service.recordTransactionOnBlockchain(validDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('should accept recording for COMPLETED transaction', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-123',
        status: 'COMPLETED',
      });
      mockPrismaService.transaction.update.mockResolvedValue({
        id: 'tx-123',
        blockchainHash: expect.any(String),
      });
      mockPrismaService.transactionHistory.create.mockResolvedValue({});

      const result = await service.recordTransactionOnBlockchain(validDto);

      expect(result).toHaveProperty('transactionHash');
      expect(result).toHaveProperty('blockchainHash');
      expect(result).toHaveProperty('explorerUrl');
      expect(result.status).toBe('pending');
      expect(mockPrismaService.transaction.update).toHaveBeenCalled();
      // Audit log should have been created
      expect(mockPrismaService.transactionHistory.create).toHaveBeenCalled();
    });

    it('should generate explorer URL for transaction', async () => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-123',
        status: 'COMPLETED',
      });
      mockPrismaService.transaction.update.mockResolvedValue({
        id: 'tx-123',
        blockchainHash: expect.any(String),
      });
      mockPrismaService.transactionHistory.create.mockResolvedValue({});

      const result = await service.recordTransactionOnBlockchain(validDto);

      expect(result.explorerUrl).toContain('sepolia.etherscan.io');
      expect(result.explorerUrl).toContain('/tx/');
    });

    it('should handle disabled blockchain by recording locally', async () => {
      // Override config to disable blockchain
      const disabledConfig = {
        get: jest.fn((key: string, defaultValue?: unknown) => {
          const config: Record<string, unknown> = {
            BLOCKCHAIN_ENABLED: 'false',
            BLOCKCHAIN_NETWORK: BlockchainNetwork.SEPOLIA,
          };
          return config[key] ?? defaultValue;
        }),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          BlockchainService,
          { provide: ConfigService, useValue: disabledConfig },
          { provide: PrismaService, useValue: mockPrismaService },
        ],
      }).compile();

      const disabledService = module.get<BlockchainService>(BlockchainService);

      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-123',
        status: 'COMPLETED',
      });
      mockPrismaService.transaction.update.mockResolvedValue({
        id: 'tx-123',
        blockchainHash: expect.any(String),
      });

      const result = await disabledService.recordTransactionOnBlockchain(validDto);

      expect(result.status).toBe('confirmed');
      expect(result.contractAddress).toBe('local');
    });
  });

  describe('verifyBlockchainTransaction', () => {
    it('should verify transaction and return result', async () => {
      const dto: VerifyBlockchainTransactionDto = {
        transactionHash: '0x123abc',
        network: BlockchainNetwork.SEPOLIA,
      };

      const result = await service.verifyBlockchainTransaction(dto);

      expect(result).toHaveProperty('verified');
      expect(result).toHaveProperty('transactionHash');
      expect(result).toHaveProperty('blockNumber');
      expect(result).toHaveProperty('status');
    });

    it('should reject invalid transaction hash (no 0x prefix)', async () => {
      const dto: VerifyBlockchainTransactionDto = {
        transactionHash: '123abc',
      };

      await expect(service.verifyBlockchainTransaction(dto)).rejects.toThrow(BadRequestException);
    });

    it('should reject empty transaction hash', async () => {
      const dto: VerifyBlockchainTransactionDto = {
        transactionHash: '',
      };

      await expect(service.verifyBlockchainTransaction(dto)).rejects.toThrow(BadRequestException);
    });
  });

  describe('getBlockchainStats', () => {
    it('should retrieve blockchain statistics', async () => {
      mockPrismaService.transaction.findMany.mockResolvedValue([
        {
          blockchainHash: '0xhash1',
          amount: { toNumber: () => 1000 },
          status: 'COMPLETED',
        },
        {
          blockchainHash: '0xhash2',
          amount: { toNumber: () => 2000 },
          status: 'PENDING',
        },
      ]);

      const stats = await service.getBlockchainStats();

      expect(stats).toHaveProperty('totalTransactions');
      expect(stats).toHaveProperty('confirmedTransactions');
      expect(stats).toHaveProperty('pendingTransactions');
      expect(stats).toHaveProperty('totalValue');
      expect(mockPrismaService.transaction.findMany).toHaveBeenCalled();
    });
  });

  describe('generateExplorerLink', () => {
    it('should generate transaction explorer link', () => {
      const hash = '0x123abc';
      const link = service.generateExplorerLink(hash, 'transaction');

      expect(link).toContain('sepolia.etherscan.io');
      expect(link).toContain('/tx/');
      expect(link).toContain(hash);
    });

    it('should generate address explorer link', () => {
      const address = '0xaddress123';
      const link = service.generateExplorerLink(address, 'address');

      expect(link).toContain('sepolia.etherscan.io');
      expect(link).toContain('/address/');
      expect(link).toContain(address);
    });
  });

  describe('isValidAddress', () => {
    it('should validate correct Ethereum addresses', () => {
      const validAddress = '0x1234567890123456789012345678901234567890';
      expect(service.isValidAddress(validAddress)).toBe(true);
    });

    it('should reject invalid addresses', () => {
      expect(service.isValidAddress('invalid')).toBe(false);
      expect(service.isValidAddress('0x123')).toBe(false);
      expect(service.isValidAddress('0xGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG')).toBe(false);
    });
  });

  describe('getStatus', () => {
    it('should return service status', () => {
      const status = service.getStatus();

      expect(status).toHaveProperty('enabled');
      expect(status).toHaveProperty('network');
      expect(status).toHaveProperty('contractAddress');
      expect(status).toHaveProperty('explorerUrl');
      expect(status.enabled).toBe(true);
      expect(status.network).toBe(BlockchainNetwork.SEPOLIA);
    });
  });

  describe('getCurrentNetwork', () => {
    it('should return current blockchain network', () => {
      const network = service.getCurrentNetwork();

      expect(network).toBe(BlockchainNetwork.SEPOLIA);
    });
  });

  describe('mocked chain recording', () => {
    const validDto: RecordTransactionOnBlockchainDto = {
      transactionId: 'tx-123',
      propertyId: 'prop-456',
      buyerAddress: '0x1234567890123456789012345678901234567890',
      sellerAddress: '0x0987654321098765432109876543210987654321',
      amount: 1000,
    };

    let contractCall: jest.SpyInstance;

    beforeEach(() => {
      mockPrismaService.transaction.findUnique.mockResolvedValue({
        id: 'tx-123',
        status: 'COMPLETED',
      });
      mockPrismaService.transaction.update.mockResolvedValue({ id: 'tx-123' });
      mockPrismaService.transactionHistory.create.mockResolvedValue({});
      contractCall = jest
        .spyOn(service as any, 'simulateSmartContractCall')
        .mockResolvedValue('0xsigned-tx-hash');
    });

    it('records the signed tx hash, DB fields and audit entry from the mocked chain call', async () => {
      const result = await service.recordTransactionOnBlockchain(validDto);

      expect(contractCall).toHaveBeenCalledTimes(1);
      expect(result.transactionHash).toBe('0xsigned-tx-hash');
      expect(result.blockchainHash).toMatch(/^0x[a-f0-9]{64}$/);
      expect(result.status).toBe('pending');
      expect(result.blockNumber).toBe(0);
      expect(result.contractAddress).toBe('0x1234567890123456789012345678901234567890');
      expect(result.explorerUrl).toContain('/tx/0xsigned-tx-hash');

      expect(mockPrismaService.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx-123' },
        data: {
          blockchainHash: result.blockchainHash,
          contractAddress: '0x1234567890123456789012345678901234567890',
        },
      });
      expect(mockPrismaService.transactionHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            transactionId: 'tx-123',
            metadata: expect.objectContaining({
              action: 'record',
              transactionHash: '0xsigned-tx-hash',
              status: 'pending',
            }),
          }),
        }),
      );
    });

    it('verifies a cached transaction recorded in this session without a new chain lookup', async () => {
      const recorded = await service.recordTransactionOnBlockchain(validDto);

      const result = await service.verifyBlockchainTransaction({
        transactionHash: recorded.transactionHash,
      });

      expect(result.transactionHash).toBe('0xsigned-tx-hash');
      expect(result.status).toBe('pending');
      expect(result.verified).toBe(false);
      expect(result.confirmations).toBe(0);
      expect(mockPrismaService.transactionHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({ action: 'verify-cached', verified: true }),
          }),
        }),
      );
    });

    it('retries a retryable chain error and succeeds on the second attempt', async () => {
      const warn = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
      jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => {
        fn();
        return 0 as unknown as NodeJS.Timeout;
      }) as any);

      contractCall
        .mockRejectedValueOnce(new Error('network error'))
        .mockResolvedValueOnce('0xretried-hash');

      const result = await service.recordTransactionOnBlockchain(validDto);

      expect(contractCall).toHaveBeenCalledTimes(2);
      expect(result.transactionHash).toBe('0xretried-hash');
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('attempt 1/3'),
      );
    });

    it('maps a non-retryable chain error to a generic InternalServerErrorException without retrying', async () => {
      contractCall.mockRejectedValue(new Error('insufficient funds'));
      const actionable = jest.spyOn(BlockchainErrorClassifier, 'getActionableMessage');

      await expect(service.recordTransactionOnBlockchain(validDto)).rejects.toThrow(
        'Failed to record transaction on blockchain',
      );

      expect(contractCall).toHaveBeenCalledTimes(1);
      expect(actionable).toHaveBeenCalledTimes(1);
      expect(actionable).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'insufficient funds' }),
      );
      expect(actionable.mock.results[0].value).toBe(
        'Transaction failed permanently: insufficient funds. Please review the error and correct your input.',
      );
    });

    it('exhausts retries for a retryable error and redacts node URLs from the mapped message', async () => {
      jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => {
        fn();
        return 0 as unknown as NodeJS.Timeout;
      }) as any);
      contractCall.mockRejectedValue(
        new Error('timeout calling https://secret.node.example/v3/key'),
      );
      const actionable = jest.spyOn(BlockchainErrorClassifier, 'getActionableMessage');

      await expect(service.recordTransactionOnBlockchain(validDto)).rejects.toThrow(
        InternalServerErrorException,
      );

      expect(contractCall).toHaveBeenCalledTimes(3);
      expect(actionable).toHaveBeenCalledTimes(3);
      expect(actionable.mock.results[2].value).toMatch(
        /^Transaction failed temporarily: timeout calling <REDACTED_URL>\. Please try again\.$/,
      );
      expect(actionable.mock.results[2].value).not.toContain('secret.node.example');
    });

    it('maps an unexpected persistence error to a generic InternalServerErrorException', async () => {
      mockPrismaService.transaction.findUnique.mockRejectedValue(new Error('db offline'));

      await expect(service.recordTransactionOnBlockchain(validDto)).rejects.toThrow(
        'Failed to record transaction on blockchain',
      );
    });

    it('records locally with a local explorer link and audit entry when disabled', async () => {
      const disabledConfig = {
        get: jest.fn((key: string, defaultValue?: unknown) => {
          const config: Record<string, unknown> = {
            BLOCKCHAIN_ENABLED: 'false',
            BLOCKCHAIN_NETWORK: BlockchainNetwork.SEPOLIA,
            BLOCKCHAIN_RPC_URL: 'https://sepolia.infura.io/v3/test',
          };
          return config[key] ?? defaultValue;
        }),
      };
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          BlockchainService,
          { provide: ConfigService, useValue: disabledConfig },
          { provide: PrismaService, useValue: mockPrismaService },
        ],
      }).compile();
      const disabledService = module.get<BlockchainService>(BlockchainService);

      const result = await disabledService.recordTransactionOnBlockchain(validDto);

      expect(result.status).toBe('confirmed');
      expect(result.contractAddress).toBe('local');
      expect(result.explorerUrl).toMatch(/^local:\/\/transaction\/0x[a-f0-9]{64}$/);
      expect(mockPrismaService.transaction.update).toHaveBeenCalledWith({
        where: { id: 'tx-123' },
        data: { blockchainHash: result.blockchainHash },
      });
      expect(mockPrismaService.transactionHistory.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            metadata: expect.objectContaining({ action: 'record-local', status: 'confirmed' }),
          }),
        }),
      );
      expect(contractCall).not.toHaveBeenCalled();
    });
  });

  describe('mocked RPC calls', () => {
    it('updates provider health from a mocked block-number and gas-price response', async () => {
      const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ result: '0x10' }),
      } as any);

      await service.checkRpcHealth();

      const summary = await service.getRpcHealthSummary();
      expect(fetchMock).toHaveBeenCalled();
      expect(summary.providers[0].isHealthy).toBe(true);
      expect(summary.providers[0].consecutiveFailures).toBe(0);
      expect(summary.providers[0].latencyMs).not.toBeNull();
      expect(summary.lastCheckAt).toBeInstanceOf(Date);
    });

    it('computes low/medium/high gas prices from the active provider', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ result: '0x3b9aca00' }),
      } as any);

      const gas = await service.getGasPrice();

      expect(gas.low).toBe('0.80 gwei');
      expect(gas.medium).toBe('1.00 gwei');
      expect(gas.high).toBe('1.50 gwei');
      expect(gas.timestamp).toBeInstanceOf(Date);
    });

    it('falls back to N/A gas prices when the active provider is unhealthy', async () => {
      const fetchMock = jest.spyOn(global, 'fetch');
      (service as any).rpcProviders[0].isHealthy = false;

      const gas = await service.getGasPrice();

      expect(gas).toMatchObject({ low: 'N/A', medium: 'N/A', high: 'N/A' });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('reports all providers degraded in the health summary after consecutive failures', async () => {
      (service as any).rpcProviders[0].consecutiveFailures = 3;
      (service as any).rpcProviders[0].isHealthy = false;

      const summary = await service.getRpcHealthSummary();

      expect(summary.providers[0]).toMatchObject({
        isHealthy: false,
        consecutiveFailures: 3,
      });
      expect(summary.network).toBe(BlockchainNetwork.SEPOLIA);
    });
  });
});
