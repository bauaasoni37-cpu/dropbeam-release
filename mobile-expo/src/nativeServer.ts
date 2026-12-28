import { NativeModules, Platform } from 'react-native';

interface NativeDropBeamServer {
  startServer(port: number): Promise<string>;
  stopServer(): Promise<boolean>;
  getPrimaryUrl(): Promise<string>;
  saveFileToDownloads(localUri: string, filename: string, mimeType: string): Promise<string>;
}

const nativeMod: NativeDropBeamServer | undefined =
  Platform.OS === 'android' ? NativeModules.DropBeamServer : undefined;

export const hasEmbeddedServer = Boolean(nativeMod);

export async function startEmbeddedServer(port = 3456): Promise<string | null> {
  if (!nativeMod) return null;
  try {
    return await nativeMod.startServer(port);
  } catch {
    return null;
  }
}

export async function getEmbeddedPrimaryUrl(): Promise<string | null> {
  if (!nativeMod) return null;
  try {
    return await nativeMod.getPrimaryUrl();
  } catch {
    return null;
  }
}

export async function saveToAndroidDownloads(
  localUri: string,
  filename: string,
  mimeType: string
): Promise<boolean> {
  if (!nativeMod) return false;
  try {
    await nativeMod.saveFileToDownloads(localUri, filename, mimeType);
    return true;
  } catch {
    return false;
  }
}
