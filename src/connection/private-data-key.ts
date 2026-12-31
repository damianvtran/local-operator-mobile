import type { PrivateDataKey } from "./storage";

export interface PrivateDataKeys {
	read(): Promise<PrivateDataKey | null>;
	write(value: PrivateDataKey): Promise<void>;
	clear(): Promise<void>;
}
let storage: PrivateDataKeys | null = null;
let cloudStorage: PrivateDataKeys | null = null;
export function configurePrivateDataKeys(
	value: PrivateDataKeys,
	cloud = false,
): void {
	if (cloud) cloudStorage = value;
	else storage = value;
}
export function privateDataKeys(cloud = false): PrivateDataKeys {
	const keys = cloud ? cloudStorage : storage;
	if (!keys) throw new Error("private key storage is not configured");
	return keys;
}
