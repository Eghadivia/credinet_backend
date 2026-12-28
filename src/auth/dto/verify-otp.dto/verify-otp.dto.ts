import { IsEmail, IsEnum, IsString } from 'class-validator';

export enum OtpType {
  REGISTER = 'REGISTER',
  RESET = 'RESET',
}

export class VerifyOtpDto {
  @IsEmail()
  email: string;

  @IsString()
  code: string;

  @IsEnum(OtpType)
  type: OtpType;
}

/** Registration-only flow: the OTP type is implied by the endpoint. */
export class VerifyRegistrationOtpDto {
  @IsEmail()
  email: string;

  @IsString()
  code: string;
}
