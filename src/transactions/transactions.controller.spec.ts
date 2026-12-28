import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from 'src/prisma/prisma.service';
import { stub } from 'src/testing/provider-stub';
import { formatTransaction, TransactionsController } from './transactions.controller';

describe('TransactionsController', () => {
  let controller: TransactionsController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [stub(PrismaService)],
    }).compile();

    controller = module.get<TransactionsController>(TransactionsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('returns both token and units from formatTransaction', () => {
    const formatted = formatTransaction({
      id: 'tx-1',
      status: 'SUCCESS',
      type: 'ELECTRICITY',
      provider: 'ibedc',
      amount: 5000,
      units: '61.2 kWh',
      token: '1234-3456-2345-3455',
    });

    expect(formatted.token).toBe('1234-3456-2345-3455');
    expect(formatted.units).toBe('61.2 kWh');
  });

  it('promotes legacy TOKEN-prefixed units to token without leaking into units', () => {
    const formatted = formatTransaction({
      id: 'tx-2',
      status: 'SUCCESS',
      type: 'ELECTRICITY',
      provider: 'ibedc',
      amount: 5000,
      units: 'TOKEN 1234-3456-2345-3455',
      token: null,
    });

    expect(formatted.token).toBe('1234-3456-2345-3455');
    expect(formatted.units).toBeUndefined();
  });

  it('falls back to legacy select when GET /transactions/:id hits missing column P2022', async () => {
    const findFirst = jest
      .fn()
      .mockRejectedValueOnce({ code: 'P2022', message: 'The column Transaction.token does not exist' })
      .mockResolvedValueOnce({
        id: 'tx-legacy',
        userId: 'u-1',
        status: 'SUCCESS',
        type: 'ELECTRICITY',
        provider: 'ibedc',
        amount: 5000,
        units: 'TOKEN 1234-3456-2345-3455',
      });

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TransactionsController],
      providers: [
        {
          provide: PrismaService,
          useValue: { transaction: { findFirst } },
        },
      ],
    }).compile();

    const ctrl = module.get<TransactionsController>(TransactionsController);
    const res = await ctrl.getTransaction({ user: { id: 'u-1' } }, 'tx-legacy');

    expect(findFirst).toHaveBeenCalledTimes(2);
    expect(res.token).toBe('1234-3456-2345-3455');
  });
});
