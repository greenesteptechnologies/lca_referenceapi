import { Request } from "express";

export const getUserRole = (req: Request): string | null => {
  const role = req.user?.Role;
  return typeof role === "string" ? role : null;
};


