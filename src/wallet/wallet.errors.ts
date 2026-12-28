import { HttpException, HttpStatus } from '@nestjs/common';

export class WalletKycRequiredException extends HttpException {
  constructor() {
    super(
      {
        statusCode: HttpStatus.BAD_REQUEST,
        code: 'WALLET_KYC_REQUIRED',
        message:
          'Complete BVN verification on Fund Wallet to get your virtual account.',
      },
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class WalletInsufficientException extends HttpException {
  constructor(balance: number, required: number) {
    super(
      {
        statusCode: HttpStatus.BAD_REQUEST,
        code: 'WALLET_INSUFFICIENT',
        message: `Insufficient wallet balance. You have ₦${balance.toFixed(2)} but need ₦${required.toFixed(2)}. Fund your wallet to continue.`,
        balance,
        required,
      },
      HttpStatus.BAD_REQUEST,
    );
  }
}
