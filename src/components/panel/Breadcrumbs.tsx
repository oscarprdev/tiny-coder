import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { ChevronLeft, ChevronRight, Folder as FolderIcon } from "lucide-react";
import { crumbForm, crumbTrail, isOnPath, splitCrumbs, type CrumbForm, type Folder } from "../../lib/breadcrumb";
import { blinkBlock } from "../../lib/selectionPainter";
import type { DirEntry } from "../../lib/types";
import { useUi } from "../../store/ui";
import { useCopy } from "../chat/CopyButton";
import { FadeScroll } from "../ui/FadeScroll";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuLabel } from "../ui/Menu";
import { Loading, SkeletonText } from "../ui/Skeleton";
import { useTooltip } from "../ui/Tooltip";

/** What a crumb's menu shows: the folders a `…` or the icon stands for, or what is in one. */
type CrumbView = { kind: "steps"; folders: Folder[] } | { kind: "folder"; path: string };

interface CrumbMenuState {
  anchor: DOMRect;
  start: CrumbView;
}

/** The folders listed so far, by path, and how to read one (again). */
interface Listing {
  dirs: Record<string, DirEntry[]>;
  onLoadDir: (path: string) => Promise<void>;
}

interface BreadcrumbsProps extends Listing {
  rootId: string;
  path: string;
  /** Has unsaved changes. */
  dirty: boolean;
}

/**
 * `src › components › FilesView.tsx`, as much of it as the header has room for: then
 * `src › … › FilesView.tsx`, then a folder icon in their place. Mounted anew for each file.
 */
export function Breadcrumbs({ rootId, path, dirty, dirs, onLoadDir }: BreadcrumbsProps) {
  const box = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLDivElement>(null);
  const shortRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState<CrumbForm>("full");
  const [menu, setMenu] = useState<CrumbMenuState | null>(null);
  const { folders, name } = splitCrumbs(path);

  useLayoutEffect(() => {
    const el = box.current;
    const full = fullRef.current;
    const short = shortRef.current;
    if (!el || !full || !short) return;
    const fit = () => {
      const room = el.getBoundingClientRect().width;
      // None while the tab is hidden: what shows stays.
      if (room > 0) setForm(crumbForm(room, full.getBoundingClientRect().width, short.getBoundingClientRect().width));
    };
    fit();
    // The rulers too: another font or the unsaved dot changes what they need.
    const observer = new ResizeObserver(fit);
    for (const node of [el, full, short]) observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const openMenu = (e: MouseEvent<HTMLElement>, start: CrumbView) => setMenu({ anchor: e.currentTarget.getBoundingClientRect(), start });

  const row = (shown: CrumbForm) => (
    <>
      {crumbTrail(folders, shown).map((crumb) => (
        <span className="crumb-wrap" key={crumb.kind === "folder" ? crumb.folder.path : crumb.kind}>
          {crumb.kind === "folder" ? (
            <button
              type="button"
              className="crumb"
              aria-haspopup="menu"
              onClick={(e) => openMenu(e, { kind: "folder", path: crumb.folder.path })}
            >
              {crumb.folder.name}
            </button>
          ) : (
            <IconButton
              label={crumb.kind === "more" ? "Hidden folders" : "Folders"}
              size="sm"
              className="crumb"
              aria-haspopup="menu"
              onClick={(e) => openMenu(e, { kind: "steps", folders: crumb.folders })}
            >
              {crumb.kind === "more" ? "…" : <FolderIcon size={13} />}
            </IconButton>
          )}
          <ChevronRight size={12} className="crumb-sep" />
        </span>
      ))}
      <FileName path={path} name={name} />
      {dirty && <span className="unsaved-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
    </>
  );

  return (
    <div ref={box} className="file-crumbs">
      <nav className="breadcrumb" aria-label="File location">
        {row(form)}
      </nav>
      {/* Never seen: how wide the two longer forms are, whichever shows. */}
      <div className="crumb-ruler" aria-hidden inert>
        <div ref={fullRef} className="breadcrumb">
          {row("full")}
        </div>
        <div ref={shortRef} className="breadcrumb">
          {row("short")}
        </div>
      </div>
      {menu && (
        <CrumbMenu
          anchor={menu.anchor}
          start={menu.start}
          rootId={rootId}
          openPath={path}
          dirs={dirs}
          onLoadDir={onLoadDir}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** The open file's name: a click copies its path in the folder, as inline code copies in the chat. */
function FileName({ path, name }: { path: string; name: string }) {
  const { copied, copy } = useCopy(path);
  const label = copied ? "Copied" : "Copy file path";
  const { handlers, tooltip, open } = useTooltip(label, undefined, { keepOnPress: true });
  return (
    <>
      <button
        type="button"
        className="crumb is-current"
        aria-label={`${label} ${path}`}
        {...handlers}
        onClick={(e) => {
          const element = e.currentTarget;
          void copy().then((ok) => ok && blinkBlock(element));
          open(element);
        }}
      >
        <FileTypeIcon name={name} size={13} />
        <span className="truncate">{name}</span>
      </button>
      {tooltip}
    </>
  );
}

interface CrumbMenuProps extends CrumbMenuState, Listing {
  rootId: string;
  openPath: string;
  onClose: () => void;
}

/** Goes down the folders in place, with a way back; picking a file opens it. */
function CrumbMenu({ anchor, start, rootId, openPath, dirs, onLoadDir, onClose }: CrumbMenuProps) {
  const [views, setViews] = useState<CrumbView[]>([start]);
  const view = views[views.length - 1]!;
  const folder = view.kind === "folder" ? view.path : null;
  const entries = folder === null ? undefined : dirs[folder];

  // Known ones too: they show at once and may have changed since.
  useEffect(() => {
    if (folder !== null) void onLoadDir(folder);
  }, [folder, onLoadDir]);

  const enter = (path: string) => setViews((all) => [...all, { kind: "folder", path }]);
  const next = <ChevronRight size={12} />;

  return (
    <Menu anchor={anchor} width={260} className="crumb-menu" onClose={onClose}>
      {views.length > 1 && (
        <MenuItem icon={<ChevronLeft size={14} />} label="Back" onSelect={() => setViews((all) => all.slice(0, -1))} />
      )}
      {folder !== null && <MenuLabel>{splitCrumbs(folder).name}</MenuLabel>}
      {/* Mounted anew for each view, so it starts at its top. */}
      <FadeScroll key={folder ?? ""} hover top={0} className="menu-scroll">
        {view.kind === "steps" &&
          view.folders.map((step) => (
            <MenuItem
              key={step.path}
              icon={<FolderIcon size={14} />}
              label={step.name}
              hint={next}
              onSelect={() => enter(step.path)}
            />
          ))}
        {entries?.map((entry) => (
          <MenuItem
            key={entry.path}
            icon={entry.isDir ? <FolderIcon size={14} /> : <FileTypeIcon name={entry.name} size={14} />}
            label={entry.name}
            hint={entry.isDir ? next : undefined}
            checked={isOnPath(entry.path, openPath)}
            onSelect={() => {
              if (entry.isDir) return enter(entry.path);
              onClose();
              useUi.getState().selectFile(rootId, entry.path);
            }}
          />
        ))}
        {folder !== null && !entries && (
          <Loading label="Loading" className="menu-skeleton">
            <SkeletonText widths={["55%", "70%", "45%"]} line={28} />
          </Loading>
        )}
        {entries?.length === 0 && <div className="menu-empty">Empty</div>}
      </FadeScroll>
    </Menu>
  );
}
