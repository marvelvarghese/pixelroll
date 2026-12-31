import { Archive, ArchiveRestore, Download, FolderMinus, FolderPlus, Heart, HeartOff, Image, Layers, Link2, Lock, LockOpen, Pencil, RotateCcw, Share, SlidersHorizontal, Tag, Trash2, Ungroup, type LucideIcon } from "lucide-react";
import type { PhotoAct } from "./photo-rules";

export const ACT_ICON: Record<PhotoAct, LucideIcon> = {
  favourite: Heart, unfavourite: HeartOff, archive: Archive, unarchive: ArchiveRestore, lock: Lock, unlock: LockOpen, tag: Tag, stack: Layers, unstack: Ungroup, adjust: SlidersHorizontal, edit: Pencil,
  download: Download, trash: Trash2, restore: RotateCcw, erase: Trash2, album: FolderPlus, send: Share, share: Link2, leaveAlbum: FolderMinus, cover: Image,
};
