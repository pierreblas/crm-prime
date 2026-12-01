import { Controller, Get, UseGuards } from "@nestjs/common";
import type { AccessTokenClaims, MyPlanDto } from "@crm/shared";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { PlansService } from "./plans.service";

@Controller("plans")
@UseGuards(JwtAuthGuard)
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  /** El plan de mi empresa, su uso y el catálogo. Lo ve cualquier usuario. */
  @Get("me")
  mine(@CurrentUser() user: AccessTokenClaims): Promise<MyPlanDto> {
    return this.plans.mine(user.role);
  }
}
