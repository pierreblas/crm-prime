import { Global, Module } from "@nestjs/common";
import { PrismaService, createPrismaService } from "./prisma.service";
import { SealTokensService } from "./seal-tokens.service";

@Global()
@Module({
  providers: [{ provide: PrismaService, useFactory: createPrismaService }, SealTokensService],
  exports: [PrismaService],
})
export class PrismaModule {}
