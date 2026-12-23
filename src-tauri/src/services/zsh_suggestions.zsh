# Tiny Coder: suggestions from the history, as fish has them. The app points ZDOTDIR at the
# folder of this file, so zsh reads it in place of the user's .zshenv. The braces make zsh parse
# all of it before anything of the user's runs, so none of their aliases can change it.
{
  # The user's ZDOTDIR comes back first: /etc/zshrc puts HISTFILE in it, and the shells started
  # from this one must not read this file.
  if [[ -n ${TINY_CODER_ZDOTDIR+set} ]]; then
    export ZDOTDIR=$TINY_CODER_ZDOTDIR
    unset TINY_CODER_ZDOTDIR
  else
    unset ZDOTDIR
  fi

  # Runs once, before the first prompt: every startup file has been read by then.
  _tiny_coder_suggest_init() {
    emulate -L zsh
    # no_local_traps: the trap set below has to outlive this function.
    setopt no_aliases no_local_traps
    precmd_functions=(${precmd_functions:#_tiny_coder_suggest_init})
    unfunction _tiny_coder_suggest_init

    (( ${+functions[_zsh_autosuggest_start]} )) && return
    zmodload -i zsh/parameter zsh/zleparameter 2>/dev/null || return
    # +X finds out whether it is there, but fails on one a plugin has loaded already.
    (( ${+functions[add-zle-hook-widget]} )) || autoload -Uz +X add-zle-hook-widget 2>/dev/null ||
      return

    typeset -g _tiny_coder_line= _tiny_coder_ghost= _tiny_coder_mark=
    add-zle-hook-widget line-pre-redraw _tiny_coder_suggest
    add-zle-hook-widget line-finish _tiny_coder_suggest_clear

    # The widgets the keys already run, another plugin's wrapper included, are wrapped in turn.
    local widget
    for widget in forward-char end-of-line vi-forward-char vi-end-of-line; do
      (( ${+widgets[$widget]} )) || continue
      zle -A $widget _tiny_coder_orig_$widget
      functions[_tiny_coder_$widget]="_tiny_coder_suggest_accept $widget || zle _tiny_coder_orig_$widget -- \"\$@\""
      zle -N $widget _tiny_coder_$widget
    done

    # ^G gives the line up without finishing it too.
    if (( ${+widgets[send-break]} )); then
      zle -A send-break _tiny_coder_orig_send-break
      functions[_tiny_coder_send-break]="_tiny_coder_suggest_clear; zle _tiny_coder_orig_send-break -- \"\$@\""
      zle -N send-break _tiny_coder_send-break
    fi

    # End as xterm sends it, which zsh leaves unbound.
    local map
    for map widget in emacs end-of-line viins vi-end-of-line vicmd vi-end-of-line; do
      [[ $(bindkey -M $map '^[[F') == *undefined-key ]] && bindkey -M $map '^[[F' $widget
    done

    # ^C gives the line up without finishing it, which would leave the suggestion on screen.
    # A trap of the user's own on it stays as it is. Only this shell can list its traps, so
    # they go through a file: in $(trap) there are none.
    local traps=unknown
    () { trap >| $1 && traps=$(<$1) } =(:)
    if (( ! ${+functions[TRAPINT]} )) && [[ $traps != unknown && $traps != *' INT'(|$'\n'*) ]]; then
      TRAPINT() {
        zle && zle _tiny_coder_suggest_clear && zle -R
        return $(( 128 + $1 ))
      }
    fi
  }

  _tiny_coder_suggest_clear() {
    emulate -L zsh
    # Only what is ours: other plugins use these too.
    [[ -n $_tiny_coder_ghost && $POSTDISPLAY == $_tiny_coder_ghost ]] && POSTDISPLAY=
    # zsh before 5.9 drops the memo, so the entry is also matched as it was written.
    region_highlight=("${(@)region_highlight:#*memo=tiny-coder}")
    [[ -n $_tiny_coder_mark ]] && region_highlight=("${(@)region_highlight:#$_tiny_coder_mark}")
    _tiny_coder_line= _tiny_coder_ghost= _tiny_coder_mark=
  }

  _tiny_coder_suggest() {
    emulate -L zsh
    _tiny_coder_suggest_clear
    # Looked for every time, as plugin managers may load it late.
    (( ${+functions[_zsh_autosuggest_start]} )) && return 0
    [[ $CONTEXT == start && -n $BUFFER && -z $POSTDISPLAY ]] || return 0

    # The latest entry that starts with the line, taken literally, and goes on after it.
    local pattern="${(b)BUFFER}?*"
    local found=${history[(r)$pattern]}
    [[ -n $found ]] || return 0

    _tiny_coder_line=$BUFFER
    _tiny_coder_ghost=${found[$#BUFFER+1,-1]}
    POSTDISPLAY=$_tiny_coder_ghost
    _tiny_coder_mark="$#BUFFER $(( $#BUFFER + $#POSTDISPLAY )) fg=8"
    region_highlight+=("$_tiny_coder_mark memo=tiny-coder")
  }

  # Takes the suggestion for the widget $1, if the user's own key asked for it with the cursor at
  # the end of the line it was made for.
  _tiny_coder_suggest_accept() {
    emulate -L zsh
    # A user's Enter or widget that moves the cursor runs no suggestion. A widget called by
    # another one keeps the caller's name in WIDGET, unless it is called with -w, so the
    # outermost function running has to be the one of $1 too: its wrapper's, or ours. Enter and
    # Tab are refused whatever they are bound to.
    [[ $WIDGET == $1 && ${widgets[$1]} == "user:${funcstack[-1]}" &&
       $KEYS != *[$'\r\n\t']* ]] || return 1
    (( ${NUMERIC-1} > 0 )) || return 1
    [[ -n $_tiny_coder_ghost && $POSTDISPLAY == $_tiny_coder_ghost &&
       $BUFFER == $_tiny_coder_line ]] || return 1
    local end=$#BUFFER
    # In vi's command mode the cursor stops on the last character.
    [[ $KEYMAP == vicmd ]] && (( end-- ))
    # MARK is -1 while a vi operator waits for its motion: accepting then would undo the motion.
    (( CURSOR >= end && MARK >= 0 && ! REGION_ACTIVE )) || return 1
    BUFFER+=$_tiny_coder_ghost
    _tiny_coder_suggest_clear
    CURSOR=$#BUFFER
  }

  if [[ -r ${ZDOTDIR-$HOME}/.zshenv || -r ${ZDOTDIR-$HOME}/.zshenv.zwc ]]; then
    source ${ZDOTDIR-$HOME}/.zshenv
  fi

  [[ -o interactive ]] && precmd_functions+=(_tiny_coder_suggest_init)
}
