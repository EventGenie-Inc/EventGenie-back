import { afterEach, describe, expect, it, vi } from "vitest";
import { vendorMediaFolder } from "../../src/modules/upload/upload-folders.js";

afterEach(() => vi.unstubAllEnvs());

describe("vendor media upload folders", () => {
  it("scopes listing media to tenant and vendor space", () => {
    vi.stubEnv("STORAGE_ENV", "dev");
    expect(vendorMediaFolder("tenant-1", "space-1", "VENDOR_SPACE")).toBe(
      "dev/t/tenant-1/vendor-spaces/space-1/listing",
    );
  });

  it("uses a server-generated draft segment for listings created after upload", () => {
    vi.stubEnv("STORAGE_ENV", "prod");
    expect(
      vendorMediaFolder(
        "tenant-1",
        null,
        "VENDOR_SPACE",
        undefined,
        undefined,
        "draft-1",
      ),
    ).toBe("prod/t/tenant-1/vendor-spaces/drafts/draft-1/listing");
  });

  it("scopes service galleries and product galleries to their parent IDs", () => {
    vi.stubEnv("STORAGE_ENV", "staging");
    expect(
      vendorMediaFolder("tenant-1", "space-1", "VENDOR_SERVICE", "service-1"),
    ).toBe(
      "staging/t/tenant-1/vendor-spaces/space-1/services/service-1/gallery",
    );
    expect(
      vendorMediaFolder(
        "tenant-1",
        "space-1",
        "VENDOR_PRODUCT",
        "service-1",
        "product-1",
      ),
    ).toBe(
      "staging/t/tenant-1/vendor-spaces/space-1/services/service-1/products/product-1",
    );
  });

  it("uses unique draft folders before service or product creation", () => {
    vi.stubEnv("STORAGE_ENV", "dev");
    expect(
      vendorMediaFolder(
        "tenant-1",
        "space-1",
        "VENDOR_SERVICE",
        undefined,
        undefined,
        "draft-svc",
      ),
    ).toContain("/services/drafts/draft-svc/gallery");
    expect(
      vendorMediaFolder(
        "tenant-1",
        "space-1",
        "VENDOR_PRODUCT",
        "service-1",
        undefined,
        "draft-prd",
      ),
    ).toContain("/products/drafts/draft-prd");
  });

  it("rejects unsafe IDs that could escape their server-selected folder", () => {
    vi.stubEnv("STORAGE_ENV", "dev");
    expect(() =>
      vendorMediaFolder("tenant/other", "space-1", "VENDOR_SPACE"),
    ).toThrow("Invalid vendor media owner id");
    expect(() => vendorMediaFolder("tenant-1", null, "VENDOR_SPACE")).toThrow(
      "draft id is required",
    );
  });
});
