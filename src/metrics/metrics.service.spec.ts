import { Test, TestingModule } from '@nestjs/testing';
import { MetricsService } from './metrics.service';
import {
  userRegistrationsTotal,
  userLoginsTotal,
  transactionsTotal,
  propertiesTotal,
  documentsTotal,
  transactionValueHistogram,
} from './metrics.controller';

describe('MetricsService - Business Metrics Wiring', () => {
  let service: MetricsService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [MetricsService],
    }).compile();

    service = module.get<MetricsService>(MetricsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('User Registrations', () => {
    it('should increment userRegistrationsTotal with email method', () => {
      const spy = jest.spyOn(userRegistrationsTotal, 'inc');
      service.recordUserRegistration('email');
      expect(spy).toHaveBeenCalledWith({ method: 'email' });
    });

    it('should increment userRegistrationsTotal with google method', () => {
      const spy = jest.spyOn(userRegistrationsTotal, 'inc');
      service.recordUserRegistration('google');
      expect(spy).toHaveBeenCalledWith({ method: 'google' });
    });
  });

  describe('User Logins', () => {
    it('should increment userLoginsTotal with email method', () => {
      const spy = jest.spyOn(userLoginsTotal, 'inc');
      service.recordUserLogin('email');
      expect(spy).toHaveBeenCalledWith({ method: 'email' });
    });

    it('should increment userLoginsTotal with google method', () => {
      const spy = jest.spyOn(userLoginsTotal, 'inc');
      service.recordUserLogin('google');
      expect(spy).toHaveBeenCalledWith({ method: 'google' });
    });

    it('should increment userLoginsTotal with api-key method', () => {
      const spy = jest.spyOn(userLoginsTotal, 'inc');
      service.recordUserLogin('api-key');
      expect(spy).toHaveBeenCalledWith({ method: 'api-key' });
    });
  });

  describe('Transactions', () => {
    it('should increment transactionsTotal and observe value in transactionValueHistogram', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');
      const valSpy = jest.spyOn(transactionValueHistogram, 'observe');

      service.recordTransaction('SALE', 'PENDING', 350000);

      expect(txSpy).toHaveBeenCalledWith({ type: 'SALE', status: 'PENDING' });
      expect(valSpy).toHaveBeenCalledWith(350000);
    });

    it('should handle recordTransaction without amount', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');
      const valSpy = jest.spyOn(transactionValueHistogram, 'observe');

      service.recordTransaction('PURCHASE', 'COMPLETED');

      expect(txSpy).toHaveBeenCalledWith({ type: 'PURCHASE', status: 'COMPLETED' });
      expect(valSpy).not.toHaveBeenCalled();
    });
  });

  describe('Properties', () => {
    it('should increment propertiesTotal when property listing is created', () => {
      const spy = jest.spyOn(propertiesTotal, 'inc');
      service.recordPropertyCreated();
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Documents', () => {
    it('should increment documentsTotal with document_type label', () => {
      const spy = jest.spyOn(documentsTotal, 'inc');
      service.recordDocumentUploaded('TITLE_DEED');
      expect(spy).toHaveBeenCalledWith({ document_type: 'TITLE_DEED' });
    });
  });

  describe('Metric wiring and label/cardinality safety', () => {
    it('exposes the shared prom-client metric instances on the service', () => {
      expect(service.userRegistrationsTotal).toBe(userRegistrationsTotal);
      expect(service.userLoginsTotal).toBe(userLoginsTotal);
      expect(service.transactionsTotal).toBe(transactionsTotal);
      expect(service.propertiesTotal).toBe(propertiesTotal);
      expect(service.documentsTotal).toBe(documentsTotal);
      expect(service.transactionValueHistogram).toBe(transactionValueHistogram);
    });

    it('defaults registration and login methods to email', () => {
      const regSpy = jest.spyOn(userRegistrationsTotal, 'inc');
      const loginSpy = jest.spyOn(userLoginsTotal, 'inc');

      service.recordUserRegistration();
      service.recordUserLogin();

      expect(regSpy).toHaveBeenCalledWith({ method: 'email' });
      expect(loginSpy).toHaveBeenCalledWith({ method: 'email' });
    });

    it('normalizes transaction type/status to uppercase so labels stay bounded', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');

      service.recordTransaction('sale', 'completed');
      service.recordTransaction('transfer', 'cancelled');

      expect(txSpy).toHaveBeenNthCalledWith(1, { type: 'SALE', status: 'COMPLETED' });
      expect(txSpy).toHaveBeenNthCalledWith(2, { type: 'TRANSFER', status: 'CANCELLED' });
    });

    it('falls back to SALE/PENDING when type or status is empty', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');

      service.recordTransaction('');
      service.recordTransaction('sale', '');

      expect(txSpy).toHaveBeenNthCalledWith(1, { type: 'SALE', status: 'PENDING' });
      expect(txSpy).toHaveBeenNthCalledWith(2, { type: 'SALE', status: 'PENDING' });
    });

    it('never attaches labels beyond the declared label names', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');
      const docSpy = jest.spyOn(documentsTotal, 'inc');

      service.recordTransaction('saLe', 'peNdInG', 10);
      service.recordDocumentUploaded('title_deed');

      expect(Object.keys(txSpy.mock.calls[0][0])).toEqual(['type', 'status']);
      expect(Object.keys(docSpy.mock.calls[0][0])).toEqual(['document_type']);
    });

    it('increments the label-less properties counter without any labels', () => {
      const spy = jest.spyOn(propertiesTotal, 'inc');

      service.recordPropertyCreated();
      service.recordPropertyCreated();

      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy).toHaveBeenCalledWith();
    });

    it('normalizes document type to uppercase and defaults to OTHER when missing', () => {
      const spy = jest.spyOn(documentsTotal, 'inc');

      service.recordDocumentUploaded('inspection_report');
      service.recordDocumentUploaded('');

      expect(spy).toHaveBeenNthCalledWith(1, { document_type: 'INSPECTION_REPORT' });
      expect(spy).toHaveBeenNthCalledWith(2, { document_type: 'OTHER' });
    });
  });

  describe('Transaction value histogram guards', () => {
    it('observes only finite, positive numeric amounts', () => {
      const valSpy = jest.spyOn(transactionValueHistogram, 'observe');

      service.recordTransaction('SALE', 'PENDING', 100000);
      service.recordTransaction('SALE', 'PENDING', 0);
      service.recordTransaction('SALE', 'PENDING', -5);
      service.recordTransaction('SALE', 'PENDING', NaN);

      expect(valSpy).toHaveBeenCalledTimes(1);
      expect(valSpy).toHaveBeenCalledWith(100000);
    });

    it('ignores numeric-looking strings and still increments the counter', () => {
      const txSpy = jest.spyOn(transactionsTotal, 'inc');
      const valSpy = jest.spyOn(transactionValueHistogram, 'observe');

      service.recordTransaction('sale', 'pending', '5000' as unknown as number);

      expect(txSpy).toHaveBeenCalledWith({ type: 'SALE', status: 'PENDING' });
      expect(valSpy).not.toHaveBeenCalled();
    });
  });
});
