import { AppService } from '@meghjs/core';
import type { CreateContactDto } from '../dtos/contact.dto';

export type Contact = { id: number; name: string; email: string };

/** In-memory store, so the sample needs no database. */
@AppService
export class ContactService {
  private nextId = 3;
  private contacts: Contact[] = [
    { id: 1, name: 'Ana Lima', email: 'ana@example.com' },
    { id: 2, name: 'Bo Chen', email: 'bo@example.com' },
  ];

  all(): Contact[] {
    return [...this.contacts];
  }

  create(input: CreateContactDto): Contact {
    const contact = { id: this.nextId++, name: input.name, email: input.email };
    this.contacts.push(contact);
    return contact;
  }

  remove(id: number) {
    this.contacts = this.contacts.filter((c) => c.id !== id);
  }

  /** Stands in for an expensive query: only partial reloads that ask run it. */
  stats() {
    const domains = new Set(this.contacts.map((c) => c.email.split('@')[1]));
    return { total: this.contacts.length, domains: domains.size, at: new Date().toISOString() };
  }
}
