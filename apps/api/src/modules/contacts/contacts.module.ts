import { Module } from "@nestjs/common";
import { ContactsController } from "./contacts.controller";
import { ContactImportService } from "./contact-import.service";
import { ContactDeleteService } from "./contact-delete.service";

@Module({
  controllers: [ContactsController],
  providers: [ContactImportService, ContactDeleteService],
})
export class ContactsModule {}
