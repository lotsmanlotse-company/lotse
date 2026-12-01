export interface NativeFix {
  lat: number;
  lon: number;
  /** metres */
  acc: number | null;
  /** m/s */
  speed: number | null;
  /** degrees from north */
  heading: number | null;
  /** ms since 1970 */
  at: number;
}

export type LotseNativeModuleEvents = {
  onLocation: (fix: NativeFix) => void;
  onTick: (e: { at: number }) => void;
  onTripError: (e: { message: string }) => void;
};
