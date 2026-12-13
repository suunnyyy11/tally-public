export type RawEmail = {
  gmailId: string;
  from: string;
  subject: string;
  /** IST date, YYYY-MM-DD */
  date: string;
  /**
   * IST date of Gmail's internalDate (when Gmail received it), YYYY-MM-DD. Gmail lists by this, so it bounds
   * where unread mail starts; the header `date` can be anything the sender wrote. Absent for SMS and fakes.
   */
  internalDate?: string;
  /** SMS only: when it was received (ISO timestamp), stored on processed_emails for midnight dedup. */
  receivedAt?: string;
  text: string;
  html: string | null;
};

export type { Extraction } from './extract';
