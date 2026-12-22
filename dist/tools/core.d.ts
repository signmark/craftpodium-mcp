export declare const MAX_INPUT = 200000;
export declare const esc: (v: unknown) => string;
export declare function parseCents(v: unknown): bigint;
export declare const money: (n: bigint) => string;
export declare function roundHalfUp(n: bigint, d: bigint): bigint;
export declare function mod97(s: string): number;
export declare function validateIban(raw: string): {
    valid: boolean;
    normalized: string;
    formatted: string;
};
export declare function validateTaxId(value: string, country?: string): {
    valid: boolean;
    kind: string;
    normalized: string;
};
export declare function auditInvoice(a: any): {
    rows: any;
    issues: any[];
    totalDiscrepancy: string;
    subtotal: string;
    grandTotal: string;
};
export declare function vatMargin(a: any): {
    base: string;
    vat: string;
    gross: string;
    profit: string;
    marginPercent: number;
    markupPercent: number;
    breakEvenUnits: number | null;
};
export declare function invoice(a: any): {
    totalCents: string;
    json: {
        number: any;
        total: string;
    };
    markdown: string;
    html: string;
};
export declare function nda(a: any): {
    title: string;
    html: string;
};
export declare function paymentQr(a: any): {
    payload: string;
};
export declare function cron(a: any): {
    description: string;
    next: string[];
};
export declare function jsonTypes(a: any): {
    typescript: string;
};
export declare function csvDiff(a: any): {
    added: any;
    removed: any;
    changed: never[];
};
export declare function utm(a: any): {
    url: string;
};
export declare function contrast(a: any): {
    ratio: number;
    AA: boolean;
    AAA: boolean;
};
