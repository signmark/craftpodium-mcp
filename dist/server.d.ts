import { Server } from '@modelcontextprotocol/sdk/server/index.js';
export declare const names: readonly ["audit_invoice_lines", "validate_iban", "validate_tax_id", "calculate_vat_and_margin", "generate_invoice_document", "generate_nda_document", "build_payment_qr_payload", "explain_cron_schedule", "json_to_typescript", "diff_structured_csv", "build_utm_url", "check_wcag_contrast"];
export declare const schemas: any;
export declare function listTools(): {
    name: "audit_invoice_lines" | "validate_iban" | "validate_tax_id" | "calculate_vat_and_margin" | "generate_invoice_document" | "generate_nda_document" | "build_payment_qr_payload" | "explain_cron_schedule" | "json_to_typescript" | "diff_structured_csv" | "build_utm_url" | "check_wcag_contrast";
    description: string;
    inputSchema: any;
}[];
export declare function call(name: string, args: any): any;
export declare function makeServer(): Server<{
    method: string;
    params?: {
        [x: string]: unknown;
        _meta?: {
            [x: string]: unknown;
            progressToken?: string | number | undefined;
            "io.modelcontextprotocol/related-task"?: {
                taskId: string;
            } | undefined;
        } | undefined;
    } | undefined;
}, {
    method: string;
    params?: {
        [x: string]: unknown;
        _meta?: {
            [x: string]: unknown;
            progressToken?: string | number | undefined;
            "io.modelcontextprotocol/related-task"?: {
                taskId: string;
            } | undefined;
        } | undefined;
    } | undefined;
}, {
    [x: string]: unknown;
    _meta?: {
        [x: string]: unknown;
        progressToken?: string | number | undefined;
        "io.modelcontextprotocol/related-task"?: {
            taskId: string;
        } | undefined;
    } | undefined;
}>;
export declare function runHttp(port?: number, host?: string): Promise<void>;
export declare function runStdio(): Promise<void>;
