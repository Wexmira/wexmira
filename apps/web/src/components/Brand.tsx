import { useAuth } from "../auth";

/** The instance's logo and name (Admin > General), falling back to the Wexmira mark. */
export function Brand({ size = 26 }: { size?: number }) {
  const { instance } = useAuth();
  const name = typeof instance["general.name"] === "string" && instance["general.name"] ? instance["general.name"] : "Wexmira";
  const logo = typeof instance["general.logoUrl"] === "string" && instance["general.logoUrl"] ? instance["general.logoUrl"] : "/favicon.svg";
  return (
    <>
      <img src={logo} alt="" width={size} height={size} style={{ objectFit: "contain" }} />
      <span className="brand-name">{name}</span>
    </>
  );
}
